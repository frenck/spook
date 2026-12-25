import { countText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { display } from "../explore/inspection/attributes.ts";
import {
  amount,
  type Fact,
  moment,
  text,
  texts,
  type WhyAnswer,
} from "./facts.ts";
import { condition } from "./question.ts";
import type { Speaker } from "./speaker.ts";
import {
  leftOutNote,
  limitNotes,
  type Place,
  problemStory,
  type Row,
  type Story,
} from "./story.ts";

const isRun = (link: Fact | undefined) =>
  link?.step === "automation" || link?.step === "script";

function heading(answer: WhyAnswer, link: Fact, speak: Speaker) {
  const { id, entities } = answer;
  const name = speak.name(id);
  const at = moment(link.when);
  const state = text(link.to);
  // Its attributes changed. When the state did is not what this is about.
  if (at === undefined || link.step === "attribute_change")
    return state ? t("{0}: {1}", name, speak.state(id, state)) : name;

  const since = speak.moment(at);
  const { deviceClass } = entities.get(id) ?? {};
  switch (condition({ id, state, deviceClass })) {
    case "on":
      return t("{0} is on, since {1}", name, since);
    case "off":
      return t("{0} is off, since {1}", name, since);
    case "open":
      return t("{0} is open, since {1}", name, since);
    case "closed":
      return t("{0} is closed, since {1}", name, since);
    default:
      return t("{0}: {1}, since {2}", name, speak.state(id, link.to), since);
  }
}

// The line of a run that did it, and the one of the trigger that set it off.
function place(link: Fact, path: unknown): Place | undefined {
  const id = text(link.entity_id);
  const at = text(path);
  if (!id || !at) return;
  return { id, key: text(link.item_id), path: at, runId: text(link.run_id) };
}

// Who did it: only as sure as the record of that run is.
function runWords(link: Fact, newer: Fact, name: string) {
  const script = link.step === "script";
  if (isRun(newer))
    return script
      ? t("It was started by the script {0}.", name)
      : t("It was started by the automation {0}.", name);

  const action = text(link.action);
  if (!action)
    return script
      ? t("Changed during a run of the script {0}.", name)
      : t("Changed during a run of the automation {0}.", name);

  const service = action.split(".")[1];
  const switched = newer.step === "state_change" && newer.to;
  if (service === "turn_on" && switched === "on")
    return script
      ? t("Turned on by the script {0}.", name)
      : t("Turned on by the automation {0}.", name);
  if (service === "turn_off" && switched === "off")
    return script
      ? t("Turned off by the script {0}.", name)
      : t("Turned off by the automation {0}.", name);
  return script
    ? t("Changed by the script {0}, with the action {1}.", name, action)
    : t("Changed by the automation {0}, with the action {1}.", name, action);
}

function runRow(link: Fact, newer: Fact, speak: Speaker): Row {
  const id = text(link.entity_id);
  const name = id
    ? speak.entity(id)
    : display(text(link.called) ?? t("Unknown"), 80);
  const details: Row["text"][] = [];
  const row: Row = {
    text: speak.say(runWords(link, newer, name)),
    more: details,
  };
  const more = (sentence: string) => details.push(speak.say(sentence));
  if (!id)
    more(
      link.step === "script"
        ? t("That script is no longer there.")
        : t("That automation is no longer there."),
    );

  const through = mapping(link.through) && text(link.through.entity_id);
  if (through)
    more(
      t("That was asked of {0}, which it is a part of.", speak.entity(through)),
    );

  row.line = place(link, link.at_step);
  if (row.line) return row;

  const calls = amount(link.calls);
  const runId = text(link.run_id);
  const at = moment(link.when);
  const key = text(link.item_id);
  if (!texts(link.rests_on).includes("trace"))
    more(t("The steps of that run are not kept."));
  else if (calls)
    more(
      countText(
        calls,
        "It called {0} action before this, and the record does not say whether that did it.",
        "It called {0} actions before this, and the record does not say which one did it.",
      ),
    );
  else more(t("The record of that run does not say which step did it."));
  if (id && key && runId && at !== undefined) row.run = { id, key, runId, at };
  return row;
}

function causeWords(link: Fact, newer: Fact, speak: Speaker) {
  const automation = newer.step === "automation";
  const at = speak.moment(moment(link.when) ?? 0);
  const id = text(link.entity_id);
  switch (link.step) {
    case "event": {
      const event = display(text(link.event_type) ?? "", 80);
      return automation
        ? t("That automation ran because of the event {0} at {1}.", event, at)
        : t("That followed the event {0} at {1}.", event, at);
    }
    case "action_call":
      return t(
        "That came with the action {0}, called at {1}.",
        display(text(link.action) ?? "", 80),
        at,
      );
  }
  if (!id) return;
  const what = speak.entity(id);
  const to = speak.state(id, link.to);
  switch (link.step) {
    case "same_moment":
      return t(
        "It follows {0}, which changed to {1} at the same moment.",
        what,
        to,
      );
    case "attribute_change":
      return automation
        ? t(
            "That automation ran because the attributes of {0} changed at {1}.",
            what,
            at,
          )
        : t(
            "That followed a change in the attributes of {0} at {1}.",
            what,
            at,
          );
    case "state_change":
      return automation
        ? t(
            "That automation ran because {0} changed to {1} at {2}.",
            what,
            to,
            at,
          )
        : t("That followed {0}, which changed to {1} at {2}.", what, to, at);
  }
}

function triggerPlace(run: Fact) {
  return run.step === "automation" && mapping(run.trigger)
    ? place(run, run.trigger.path)
    : undefined;
}

// Where it stops, and whether that is an answer or the end of the records.
function endWords(chain: Fact[], end: Fact, speak: Speaker) {
  const at = moment(end.when);
  switch (end.kind) {
    case "trigger": {
      const { trigger } = chain[chain.length - 1];
      const platform = mapping(trigger) && text(trigger.platform);
      return platform
        ? t(
            "That automation ran on its own trigger, of the type {0}.",
            display(platform, 60),
          )
        : t(
            "That automation ran on a trigger of its own. Which one is not on record.",
          );
    }
    case "person": {
      const called = text(end.called);
      if (!called)
        return t(
          "Somebody asked for it, with an account that no longer exists.",
        );
      return end.system
        ? t("The system account {0} asked for it.", display(called, 80))
        : t("{0} asked for it.", display(called, 80));
    }
    case "device": {
      const own = [...chain]
        .reverse()
        .find((link) => link.entity_id === end.entity_id && "to" in link);
      if (own?.to === "unavailable")
        return t(
          "Its integration could not reach it, or marked it as unavailable. Why is not on record.",
        );
      return end.has_device
        ? t("The device itself, or somebody at the device.")
        : t(
            "It changed by itself or through its integration. Who or what did it is not on record.",
          );
    }
    case "integration":
      return t(
        "An action was called without anybody signed in, like by an integration. Which one is not on record.",
      );
    case "home_assistant_started":
      return at === undefined
        ? t("Home Assistant set it up when it started.")
        : t(
            "Home Assistant started at {0} and set it up. Whether this came from the device or from before is not on record.",
            speak.moment(at),
          );
    case "not_loaded":
      return t("Its integration is not loaded, so it is unavailable.");
    case "reload":
      return t(
        "There was a reload at {0}, with {1}, and that sets it up again. Whether this came from the device or from before is not on record.",
        speak.moment(at ?? 0),
        display(text(end.reload) ?? "", 80),
      );
    case "set_up_again":
      return t("It was gone for a while, and then it was set up again.");
    case "back_from_unavailable":
      return t(
        "It came back after it was unavailable. The records do not say whether the device or its integration did that.",
      );
    case "records_gone":
      return t("The records stop here. What came before this is not known.");
    case "loop":
      return t("From here the records only point back at themselves.");
    case "depth_limit":
      return t("There is more before this. Spook stops looking here.");
    default:
      return t("What came before this is not known.");
  }
}

export function whyStory(answer: WhyAnswer, speak: Speaker): Story {
  const { id, chain, end, limits, leftOut } = answer;
  if (answer.problem)
    return problemStory(answer.problem, answer, speak, speak.name(id));

  const [first] = chain;
  const rows: Row[] = [];
  if (first.step === "attribute_change")
    rows.push({
      text: [
        t(
          "Its state stayed the same. Its attributes changed at {0}.",
          speak.moment(moment(first.when) ?? 0),
        ),
      ],
    });
  chain.slice(1).forEach((link, index) => {
    const newer = chain[index];
    if (isRun(link)) {
      rows.push(runRow(link, newer, speak));
      return;
    }
    const words = causeWords(link, newer, speak);
    if (words) rows.push({ text: speak.say(words), line: triggerPlace(newer) });
  });
  if (end)
    rows.push({
      text: [endWords(chain, end, speak)],
      line:
        end.kind === "trigger"
          ? triggerPlace(chain[chain.length - 1])
          : undefined,
    });

  const notes = limitNotes(limits);
  if (leftOut) notes.unshift(leftOutNote(speak.name(id)));
  return { heading: heading(answer, first, speak), rows, notes };
}
