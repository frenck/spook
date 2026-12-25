import { listText, locale, t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import { readableKey } from "../home/domain-names.ts";
import { ruleList, timeUnit } from "../live/rule-format.ts";
import type { Code, FactsOf, Reason, ReasonTexts } from "./facts.ts";

// How the one who asks writes a name in a sentence.
type Naming = {
  entity: (id: string) => string;
  state: (id: string, value: unknown) => string;
  // An earlier step of the run, by its path.
  step: (path: string) => string;
};

// A value from the YAML, or that a template gave. Never more than a line.
// The way it is in YAML or in the states: text as it is, the rest as JSON.
export function asText(value: unknown) {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

export function written(value: unknown) {
  return value === "" ? t("(empty)") : display(asText(value), 160);
}

// How long something takes, in the two or three units that matter.
export function lasting(seconds: number) {
  const units = [
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
  ] as const;
  const parts: string[] = [];
  let left = seconds;
  for (const [unit, size] of units) {
    const count = Math.floor(left / size);
    if (count) parts.push(timeUnit(count, unit));
    left -= count * size;
  }
  left = Math.round(left * 1000) / 1000;
  if (left || !parts.length) parts.push(timeUnit(left, "second"));
  return ruleList(parts);
}

const number = (value: number) => value.toLocaleString(locale);

// Every reason the home can give is one or more sentences that stand on their
// own. A reason inside a reason comes after it, as the next sentence: put
// halfway another one, it would not read in every language.
export function reasonWords(naming: Naming) {
  const { entity, state, step } = naming;

  const words = <C extends Code>({
    code,
    facts,
  }: {
    code: C;
    facts: FactsOf<C>;
  }) => (texts[code] as (facts: FactsOf<C>) => string)(facts);
  const and = (sentence: string, because: Reason) =>
    sentence + " " + words(because);

  // One variable uses the next: only the first and the last of them matter.
  function reads({ name, because }: FactsOf<"reads_unknown">) {
    let last: Reason = because;
    let source: string | undefined;
    while (last.code === "reads_unknown") {
      source = last.facts.name;
      last = last.facts.because;
    }
    return and(
      source === undefined
        ? t("It uses {0}, which is not known.", display(name))
        : t(
            "It uses {0}, which comes from {1}, and that is not known.",
            display(name),
            display(source),
          ),
      last,
    );
  }

  const texts: ReasonTexts = {
    not_told: () => t("Spook cannot tell from here on."),
    home_assistant: ({ said }) =>
      t("Home Assistant says: “{0}”", display(said, 500)),
    stop_with_error: ({ message }) =>
      t("Its message is: “{0}”", display(message, 500)),

    reads_unknown: reads,
    reads_changed: ({ entity_id, because }) =>
      and(t("It looks at {0}.", entity(entity_id)), because),
    reads_house: ({ because }) => and(t("It looks at your home."), because),
    reads_clock: ({ because }) => and(t("It looks at the time."), because),

    no_trigger_given: () =>
      t("No trigger is chosen, so what starts it is not known."),
    not_there_yet: () => t("Home Assistant does not have it yet."),
    context_of_a_run: () => t("Only a real run has a context."),
    trigger_data_not_given: () => t("What the trigger saw is not filled in."),
    trigger_data_partly_known: () =>
      t("Only a part of what the trigger saw is known."),
    set_by_a_trigger: () => t("A trigger sets it, and no trigger is chosen."),
    drawn: () => t("It is drawn at random."),
    response: (facts) =>
      t(
        "It is the response of the step “{0}”, and only a real run gets that.",
        step(facts.step),
      ),
    response_if_any: (facts) =>
      t(
        "It is the response of the step “{0}”. Only a real run gets that, and there is none when that step fails.",
        step(facts.step),
      ),
    wait_for_the_house: () =>
      t("Only the wait itself can tell, and it waits for your home."),
    wait_for_something: () =>
      t("Only the wait itself can tell, and it waits for something to happen."),
    set_by_a_waited_trigger: (facts) =>
      t(
        "A trigger that the step “{0}” waits for sets it, if it happens.",
        step(facts.step),
      ),

    step_changes: (facts) =>
      t("The step “{0}” changes that.", step(facts.step)),
    step_may_change: (facts) =>
      t("The step “{0}” can change that.", step(facts.step)),
    step_waits: (facts) =>
      t("The step “{0}” waits before that.", step(facts.step)),
    step_hands_over: (facts) =>
      t(
        "The step “{0}” passes on {1}, and that can change it.",
        step(facts.step),
        display(facts.field),
      ),
    step_calls: (facts) =>
      t(
        "The step “{0}” runs {1}, and that can change it.",
        step(facts.step),
        display(facts.action),
      ),
    step_fires: (facts) =>
      t(
        "The step “{0}” fires the event {1}. Something listens for it, and can change anything.",
        step(facts.step),
        display(facts.event),
      ),
    step_runs: (facts) =>
      t("The step “{0}” runs that script.", step(facts.step)),
    step_starts: (facts) =>
      t(
        "The step “{0}” starts {1}, and that goes on next to this.",
        step(facts.step),
        entity(facts.entity_id),
      ),
    step_goes_on: (facts) =>
      t(
        "This was started by the step “{0}”, and what comes after that step goes on next to this.",
        step(facts.step),
      ),

    state_of_now: () =>
      t(
        "It follows the clock. How it is now is known, how it is at another time is not.",
      ),
    how_long_at_another_time: () =>
      t("How long something is as it is, is not known for another time."),
    condition_at_another_time: ({ kind }) =>
      t(
        "What a condition of the type {0} says at another time is not known.",
        kindName(kind),
      ),
    clock_not_pretended: () =>
      t("It reads the clock in a way Spook cannot pretend another time for."),

    scene_not_walked: () =>
      t("It turns on a scene, and Spook does not follow what that does."),
    device_action_not_walked: () =>
      t("It is a device action, and Spook does not follow what that does."),
    event_not_walked: () =>
      t("It fires an event, and Spook does not follow what that does."),
    parallel_not_walked: () =>
      t("It runs steps side by side, and Spook does not follow those."),
    repeat_not_walked: () =>
      t("It repeats steps, and Spook does not follow those."),
    step_kind_unknown: ({ kind }) =>
      t("Spook does not know a step of the type {0}.", kindName(kind)),

    rounds_unknown: ({ because }) =>
      and(t("How often it repeats is not known."), because),
    too_many_rounds: ({ rounds }) =>
      t(
        "It repeats too often to follow to the end. Spook stopped after round {0}.",
        number(rounds),
      ),
    count_no_number: ({ value }) =>
      t("Its count is not a whole number: {0}.", written(value)),
    items_no_list: () => t("What it repeats for is not a list."),

    script_calls_itself: ({ entity_id }) =>
      t(
        "{0} is running here already. It runs itself again, and Spook does not follow that.",
        entity(entity_id),
      ),
    scripts_too_deep: ({ entity_id, depth }) =>
      t(
        "It runs {0}, and that is more than {1} scripts deep. Spook does not follow it that far.",
        entity(entity_id),
        number(depth),
      ),
    too_many_steps: ({ entity_id }) =>
      t(
        "It runs {0}, after more steps in loops and scripts than Spook follows.",
        entity(entity_id),
      ),
    script_unreadable: ({ entity_id, because }) =>
      and(t("Spook cannot read {0}.", entity(entity_id)), because),
    script_not_opened: ({ entity_id }) =>
      t(
        "Spook does not follow {0}. It is written by hand in a YAML file, or it changed after Home Assistant loaded it.",
        entity(entity_id),
      ),
    script_fields_unknown: ({ entity_id, because }) =>
      and(t("Which fields {0} gets is not known.", entity(entity_id)), because),
    script_may_run_already: ({ entity_id, because }) =>
      and(
        t(
          "Whether {0} is running already by then is not known.",
          entity(entity_id),
        ),
        because,
      ),
    script_runs_already: ({ entity_id, mode }) =>
      t(
        "{0} is running already, and its mode is {1}, so it does not start again.",
        entity(entity_id),
        display(mode),
      ),
    script_turns_this_off: ({ entity_id }) =>
      t(
        "{0} goes on next to this automation and turns it off, and that stops this run. How far this run gets is not known.",
        entity(entity_id),
      ),
    script_response_no_mapping: ({ entity_id }) =>
      t("The response of {0} is not a mapping.", entity(entity_id)),

    enabled_drawn: () => t("Whether this step is enabled is drawn at random."),
    enabled_unknown: ({ because }) =>
      and(t("Whether this step is enabled is not known."), because),
    response_may_be_missing: ({ because }) =>
      and(t("Whether it ends with an error is not known."), because),
    runs_something_else: ({ action }) =>
      t(
        "{0} starts another run, and Spook does not follow that one.",
        display(action),
      ),
    changes_the_setup: ({ action }) =>
      t(
        "{0} changes how your home is set up, and Spook does not follow that.",
        display(action),
      ),
    toggles_itself: ({ because }) =>
      and(t("It turns this automation itself on or off."), because),
    may_turn_itself_off: ({ because }) =>
      and(
        t(
          "It turns this automation off. Whether that stops this run is not known.",
        ),
        because,
      ),
    stop_actions_unclear: () =>
      t(
        "It turns this automation off, and its stop_actions is not a yes or a no.",
      ),

    condition_reads_unknown: ({ kind }) =>
      t(
        "What a condition of the type {0} looks at is not known, and an earlier step changes something.",
        kindName(kind),
      ),
    value_template_reads_unknown: () =>
      t(
        "What the value template of this condition looks at is not known, and an earlier step changes something.",
      ),
    template_draws: () => t("A template in it draws something at random."),
    condition_draws: ({ kind }) =>
      t("A condition of the type {0} draws at random.", kindName(kind)),

    duration_drawn: ({ key }) => t("Its {0} is drawn at random.", display(key)),
    duration_unknown: ({ key, because }) =>
      and(t("Its {0} is not known.", display(key)), because),
    may_time_out: () =>
      t(
        "When the wait takes too long, continue_on_timeout ends the run there. Whether that happens is not known.",
      ),
    wait_draws: () => t("It draws something at random."),
    times_out_unknown: ({ because }) =>
      and(t("Whether the wait takes too long is not known."), because),
    waits_forever: () =>
      t(
        "It waits forever. Its template is false now, and nothing it looks at can make it true.",
      ),

    action_unknown: ({ because }) =>
      and(t("Which action it runs is not known."), because),
    target_unknown: ({ because }) =>
      and(t("What its target is, is not known."), because),
    target_may_be_invalid: () =>
      t("Its target may not be valid, and the rest of its data is not known."),
    features_unknown: ({ entity_id, action, because }) =>
      and(
        t(
          "Whether {0} supports {1} is not known.",
          entity(entity_id),
          display(action),
        ),
        because,
      ),
    features_unreadable: () =>
      t("Which features it needs is not something Spook can read."),
    data_may_be_refused: ({ because }) =>
      and(t("Whether the action accepts its data is not known."), because),
    entity_may_refuse: ({ entity_id, because }) =>
      and(
        t("Whether {0} accepts this is not known.", entity(entity_id)),
        because,
      ),
    data_unknown: ({ because }) => and(t("Its data is not known."), because),
    replaces_with_unknown: ({ because }) =>
      and(
        t("It replaces its own notification, with data that is not known."),
        because,
      ),
    no_rule_no_entity: ({ action }) =>
      t(
        "What {0} changes is not known to Spook, and it has no entity as its target.",
        display(action),
      ),
    variable_draws: ({ name }) =>
      t("The variable {0} is drawn at random.", display(name)),

    no_rule: ({ action }) =>
      t("What {0} changes is not known to Spook.", display(action)),
    no_options: ({ entity_id }) => optionsNotListed(entity_id),
    is_a_group: ({ entity_id }) =>
      t(
        "{0} is a group. Home Assistant passes this on to its members, each as it is.",
        entity(entity_id),
      ),
    data_handed_on: ({ action, handed_to }) =>
      t(
        "{0} passes its data on to {1}, and Spook does not follow what that does.",
        display(action),
        display(handed_to),
      ),
    other_domain: ({ entity_id, domain, action }) =>
      t(
        "{0} is not a {1} entity. What {2} does with it is up to that action.",
        entity(entity_id),
        display(domain),
        display(action),
      ),
    text_may_be_refused: ({ entity_id }) =>
      t(
        "{0} may refuse this text. It does not say what it accepts, or the text does not fit.",
        entity(entity_id),
      ),
    amount_may_be_refused: ({ action }) =>
      t(
        "{0} refuses an amount that does not fit its steps, and Spook does not check that.",
        display(action),
      ),
    preset_modes_not_reported: ({ entity_id, value }) =>
      t(
        "{0} does not list its preset modes. Whether it accepts {1} is not known.",
        entity(entity_id),
        written(value),
      ),
    field_missing: ({ field }) =>
      t("The field {0} is not there.", display(field)),
    range_not_reported: ({ entity_id }) =>
      t("{0} does not say what its range is.", entity(entity_id)),
    options_not_reported: ({ entity_id }) => optionsNotListed(entity_id),
    text_may_be_left_alone: ({ entity_id }) =>
      t(
        "{0} may not take over this text. It does not say what it accepts, or the text does not fit.",
        entity(entity_id),
      ),
    step_with_amount: ({ action }) =>
      t(
        "Spook does not work out what {0} does with an amount or a cycle.",
        display(action),
      ),
    step_not_reported: ({ entity_id }) =>
      t(
        "{0} does not say what its value, step and range are.",
        entity(entity_id),
      ),
    steps_from_where_it_is: ({ action, entity_id }) =>
      t(
        "{0} starts from where {1} is and stops at the end of its range. Spook does not work that out.",
        display(action),
        entity(entity_id),
      ),
    asks_for_more: ({ field }) =>
      t(
        "It asks for {0}, and Spook does not work out what that does.",
        display(field),
      ),
    steps_brightness: () =>
      t(
        "It changes the brightness in steps, which stop at full and at off. Spook does not work that out.",
      ),
    brightness_no_number: () =>
      t("The brightness it asks for is not a number."),
    default_profile: () => t("A default light profile applies to it."),
    color_temperature_as_color: () =>
      t(
        "It asks for a color temperature, and Home Assistant turns that into a color for this light.",
      ),
    color_temperature_out_of_range: () =>
      t("The color temperature is outside the range of the light."),
    notification_text_unknown: ({ because }) =>
      and(
        t(
          "An earlier step shows this notification with text that is not known, so whether this text is new is not known either.",
        ),
        because,
      ),
    clears_a_phone: ({ tag }) =>
      t(
        "It clears the notification with the tag {0}. Home Assistant does not know whether the phone shows it now.",
        written(tag),
      ),
    replaces_on_a_phone: ({ tag }) =>
      t(
        "It replaces the notification with the tag {0}. Home Assistant does not know whether the phone shows it now.",
        written(tag),
      ),

    response_not_defined: ({ name }) =>
      t("The response variable {0} is not defined.", display(name)),
    no_time_period: ({ key, because }) =>
      and(t("Its {0} is not a time period.", display(key)), because),
    timed_out: () =>
      t("The wait takes too long, and continue_on_timeout ends the run there."),
    action_not_found: ({ action }) =>
      t("Home Assistant does not have the action {0}.", display(action)),
    only_gives_a_response: () =>
      t(
        "It only gives a response, and there is no response_variable to keep it in.",
      ),
    gives_no_response: () =>
      t("It does not give a response, but it has a response_variable for one."),
    features_missing: ({ entity_id, action }) =>
      t("{0} does not support {1}.", entity(entity_id), display(action)),
    outside_the_range: ({ value, entity_id, min, max }) =>
      t(
        "{0} is outside the range of {1}, which goes from {2} to {3}.",
        written(value),
        entity(entity_id),
        written(min),
        written(max),
      ),
    not_an_option: ({ value, entity_id }) =>
      t("{0} is not an option of {1}.", written(value), entity(entity_id)),
    not_a_preset_mode: ({ value, entity_id }) =>
      t("{0} is not a preset mode of {1}.", written(value), entity(entity_id)),
    trigger_variables_fail: ({ because }) =>
      and(
        t(
          "Its trigger variables have an error, so Home Assistant sets up none of its triggers.",
        ),
        because,
      ),

    turns_itself_off: () =>
      t("It turns this automation off, and that stops this run."),

    error_passed_over: () =>
      t(
        "With continue_on_error the run goes on when this fails. Whether it fails is not known.",
      ),
    alerts_again: ({ tag }) =>
      t(
        "It replaces the notification with the tag {0}, and the phone alerts again. Only an Android phone that is told alert_once does not.",
        written(tag),
      ),
    ends_this_sequence: () =>
      t(
        "These steps end here, and the run goes on with what comes after them.",
      ),
    ends_this_round: () =>
      t("This round ends here, and the run goes on after it."),
    ends_this_script: () =>
      t("This script ends here, and what runs it goes on."),

    is_off: () => t("It is turned off, so its triggers do not start it now."),
    runs_already: () =>
      t(
        "It is running now and its mode is single, so a start now would be skipped.",
      ),
    trigger_disabled: ({ index }) =>
      t(
        "Trigger {0} is disabled, so it does not start this.",
        number(index + 1),
      ),
    trigger_not_just_now: ({ entity_id, state: now }) =>
      t(
        "{0} is {1} now, so this trigger could not have happened just now.",
        entity(entity_id),
        state(entity_id, now),
      ),
    fields_not_given: ({ names }) =>
      t(
        "Not filled in: {0}. A template sees that as not defined.",
        listText(names.map((name) => display(name))),
      ),
    not_assumed: ({ entity_id }) =>
      t(
        "Home Assistant has no state of {0}, so what you filled in for it is not used.",
        entity(entity_id),
      ),

    may_reach_this: ({ action, entity_id }) =>
      t(
        "{0} can reach {1}, if the run gets there.",
        display(action),
        entity(entity_id),
      ),
    // Which action it is can be unknown as well. Then this is not an ID.
    may_reach_any: ({ action }) =>
      action.includes(".")
        ? t(
            "{0} can reach something that opens, unlocks or arms, because its target is not known.",
            display(action),
          )
        : t(
            "A step further on can reach something that opens, unlocks or arms, because what it does is not known.",
          ),
    handed_over: ({ action, entity_id }) =>
      t(
        "{0} is given {1}, and can use it.",
        display(action),
        entity(entity_id),
      ),

    too_slow: () =>
      t(
        "Your home could not work it out in time. That says nothing about what it does.",
      ),
    devices_not_loaded: ({ names }) =>
      t(
        "Checking this can make Home Assistant set up or install something for {0}.",
        listText(names.map((name) => display(name))),
      ),
    not_saved: () => t("Home Assistant has nothing saved under this ID."),
    not_managed: () =>
      t(
        "It comes from a YAML file, so Spook cannot read the version Home Assistant uses.",
      ),
    saved_unreadable: () =>
      t("Home Assistant could not read the saved version."),
    no_such_trigger_saved: () =>
      t("The saved version does not have this trigger."),
    invalid: ({ because }) =>
      and(t("Home Assistant does not accept this YAML."), because),
    invalid_no_reason: () =>
      t("Home Assistant does not accept this YAML, and does not say why."),
    no_trigger_with_id: ({ id }) =>
      t("It does not have a trigger with the ID {0}.", written(id)),
    which_trigger: () => t("Choose the trigger that starts it."),
    no_trigger_at: ({ index }) =>
      t("It does not have a trigger {0}.", number(index + 1)),
    which_entity: ({ key }) =>
      t("Choose the entity that {0} is about.", display(key)),
    not_a_moment: ({ key }) => t("{0} is not a date and time.", display(key)),
    not_an_entity_id: ({ asked }) =>
      t("{0} is not an entity ID.", written(asked)),
    assume_unknown_keys: ({ entity_id, names }) =>
      t(
        "What you filled in for {0} has something Spook does not know: {1}.",
        entity(entity_id),
        listText(names.map((name) => display(name))),
      ),
    assume_no_attributes: ({ entity_id }) =>
      t(
        "Spook cannot use the attributes you filled in for {0}.",
        entity(entity_id),
      ),
    assume_no_state: ({ entity_id }) =>
      t("Spook cannot use the state you filled in for {0}.", entity(entity_id)),
  };

  function optionsNotListed(id: string) {
    return t("{0} does not list its options.", entity(id));
  }

  return (reason: Reason): string => words(reason);
}

// The type of a step or a condition, the way the documentation writes it.
function kindName(kind: string) {
  return display(readableKey(kind), 60);
}
