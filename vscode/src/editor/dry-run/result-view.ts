import { t } from "../../i18n.ts";
import type { Entity } from "../home/entities.ts";
import { homeMoment } from "../home-time.ts";
import { type Labels, plain, speaker } from "../why/speaker.ts";
import type { Row } from "../why/story.ts";
import { compareStory } from "./compare-story.ts";
import type { DryRunAnswer, DryRunQuestion } from "./facts.ts";
import { aboutText, runStory, type Spot } from "./story.ts";
import type { Subject, SubjectText } from "./subject.ts";
import {
  pretendedIn,
  triggerName,
  type TypedValues,
  type Wording,
} from "./values.ts";
import { reasonWords } from "./words.ts";

export type DryRunResult = {
  answer: DryRunAnswer;
  question: DryRunQuestion;
  // What was filled in when it was asked.
  typed: TypedValues;
  labels?: Labels;
  entities: ReadonlyMap<string, Entity>;
};

// The answer about a text. Or why there is none: the YAML itself has a mistake,
// or the home did not answer.
export type PanelContent =
  | { result: DryRunResult; subjectText: SubjectText; text: string }
  | { wrong: string; at?: number; text?: string };

// Where a row of the page can go to.
export type RowPlace = Spot | { offset: number };

type PanelView = {
  result: string;
  rows: Row<RowPlace>[];
  notes: string[];
};

type AnswerThat<Told extends DryRunAnswer["told"]> = Extract<
  DryRunAnswer,
  { told: Told }
>;

// The words of the home for a problem that is about the YAML, not about what
// was filled in.
const aboutYaml = new Set(["invalid", "invalid_no_reason"]);

export const isYamlMistake = (answer: DryRunAnswer) =>
  answer.told === "nothing" && aboutYaml.has(answer.why.code);

export function wordingOf({ answer, labels, entities }: DryRunResult): Wording {
  const names = new Map(answer.entities);
  // The answer names what the walk came across. A trigger can watch more.
  const watched =
    answer.told === "run"
      ? answer.triggers.flatMap(({ watches }) => watches)
      : [];
  for (const id of watched)
    if (!names.has(id)) names.set(id, { name: entities.get(id)?.name ?? id });
  return {
    speak: speaker(answer, names, labels, answer.askedAt),
    labels,
    entities,
  };
}

export function contentView(
  content: PanelContent | undefined,
  subject: Subject,
): PanelView {
  if (!content) return { result: "", rows: [], notes: [] };
  if ("result" in content)
    return resultView(content.result, content.subjectText, subject);
  const { wrong, at } = content;
  const line = at === undefined ? undefined : { offset: at };
  return { result: "", rows: [{ text: [wrong], line }], notes: [] };
}

function resultView(
  result: DryRunResult,
  { config }: SubjectText,
  subject: Subject,
): PanelView {
  const { answer } = result;
  switch (answer.told) {
    case "run":
      return runView(answer, result, config, subject);
    case "asks":
      return setupView(answer, result);
    case "nothing":
      return nothingView(answer, result);
  }
}

function runView(
  answer: AnswerThat<"run">,
  result: DryRunResult,
  config: Record<string, unknown>,
  subject: Subject,
): PanelView {
  const { speak } = wordingOf(result);
  const pretence = pretendedIn(result.question);
  if (!result.question.compare)
    return runStory(answer, config, speak, pretence);

  const { saved } = answer;
  const savedConfig = saved?.there ? subject.saved(saved.revision) : undefined;
  return compareStory(
    answer,
    { saved: savedConfig ?? {}, now: config },
    speak,
    pretence,
    subject.where,
  );
}

// Home Assistant first has to set up what its devices need.
function setupView(
  answer: AnswerThat<"asks">,
  result: DryRunResult,
): PanelView {
  const { speak, words } = plainWords(result);
  const names = answer.integrations.map(({ name }) => name);
  return {
    result: plain(
      speak.say(words({ code: "devices_not_loaded", facts: { names } })),
    ),
    rows: [],
    notes: [
      t("It was not checked yet. Nothing is switched, whatever you choose."),
    ],
  };
}

function nothingView(
  answer: AnswerThat<"nothing">,
  result: DryRunResult,
): PanelView {
  const { speak, words } = plainWords(result);
  return {
    result: isYamlMistake(answer)
      ? t("There is a mistake in the YAML.")
      : t("Spook cannot tell what this would do."),
    rows: [
      {
        text: speak.say(words(answer.why)),
        line: answer.path && { yaml: answer.path },
      },
    ],
    notes: [],
  };
}

// The words for a reason without a run, so without steps that have a name.
function plainWords(result: DryRunResult) {
  const { speak } = wordingOf(result);
  const words = reasonWords({
    entity: speak.entity,
    state: speak.state,
    step: (path) => path,
  });
  return { speak, words };
}

// Of when the answer is, how many of its values are pretended, and what
// started it.
export function aboutResult(result: DryRunResult, pretended: number) {
  const { answer } = result;
  if (answer.told !== "run") return "";
  const moment = (at: number) => homeMoment(answer, at, answer.askedAt);
  const about = aboutText(
    moment(answer.askedAt),
    pretended,
    answer.at === undefined ? undefined : moment(answer.at),
  );

  const asked = result.question.trigger;
  const trigger =
    asked && "index" in asked
      ? answer.triggers.find(({ index }) => index === asked.index)
      : undefined;
  if (!trigger) return about;
  const name = triggerName(trigger, wordingOf(result).speak);
  return about + " " + t("Started by: {0}.", name);
}
