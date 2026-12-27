import {
  InputBoxValidationSeverity,
  type QuickInputButton,
  QuickInputButtons,
  ThemeIcon,
  window,
} from "vscode";

import { t } from "../../../i18n.ts";
import type { Macro } from "./definitions.ts";
import {
  asked,
  forgotQuotes,
  oneValue,
  severalValues,
  type Values,
} from "./try-macro.ts";

// Gives an expression, like `states('light.hall')`.
type FromEntity = (title: string) => Promise<string | undefined>;

type Question = {
  id: string;
  title: string;
  prompt: string;
  // What the macro uses itself.
  usual?: string;
  problem(value: string): string | undefined;
};

function questions(macro: Macro, source: string): Question[] {
  const example = t("Text goes between quotes, like 'hall'.");
  const list = asked(macro).map((parameter): Question => {
    const { name, default: usual } = parameter;
    return {
      id: "=" + name,
      title: name,
      prompt:
        usual === undefined
          ? t("“{0}” has no default.", name) + " " + example
          : example,
      ...(usual !== undefined && { usual }),
      problem(value) {
        if (!value.trim())
          return usual === undefined
            ? t("This macro needs a value for “{0}”.", name)
            : undefined;
        if (!oneValue(value)) return t("This is not one value.");
        if (value !== usual && forgotQuotes(value, source))
          return t("Text goes between quotes: '{0}'.", value.trim());
      },
    };
  });
  if (macro.varargs)
    list.push({
      id: "varargs",
      title: t("More values"),
      prompt: t(
        "This macro takes more values. Put commas between them, or leave this empty.",
      ),
      problem: (value) =>
        value.trim() && !severalValues(value, false)
          ? t("Write values, with commas between them.")
          : undefined,
    });
  if (macro.kwargs)
    list.push({
      id: "kwargs",
      title: t("More values with a name"),
      prompt: t(
        "This macro takes other names too. Write name=value, or leave this empty.",
      ),
      problem: (value) =>
        value.trim() && !severalValues(value, true)
          ? t("Write name=value, with commas between them.")
          : undefined,
    });
  return list;
}

type Answer = { value: string; back?: true } | undefined;

// One box for one value. It starts with the default, and a value taken from an
// entity lands in the same box, so it shows what is about to be used.
async function askOne(
  question: Question,
  start: string,
  step: { title: string; at: number; of: number },
  fromEntity: FromEntity,
): Promise<Answer> {
  const entity: QuickInputButton = {
    iconPath: new ThemeIcon("symbol-event"),
    tooltip: t("Take It from an Entity…"),
  };
  let value = start;
  for (;;) {
    const box = window.createInputBox();
    box.title = step.title + " · " + question.title;
    box.step = step.at;
    box.totalSteps = step.of;
    box.prompt = question.prompt;
    box.value = value;
    box.ignoreFocusOut = true;
    box.buttons = [...(step.at > 1 ? [QuickInputButtons.Back] : []), entity];
    const answer = await new Promise<Answer | "entity">((resolve) => {
      box.onDidChangeValue(() => {
        box.validationMessage = undefined;
      });
      box.onDidAccept(() => {
        const message = question.problem(box.value);
        if (!message) return resolve({ value: box.value.trim() });
        box.validationMessage = {
          message,
          severity: InputBoxValidationSeverity.Error,
        };
      });
      box.onDidTriggerButton((button) =>
        resolve(
          button === entity ? "entity" : { value: box.value, back: true },
        ),
      );
      box.onDidHide(() => resolve(undefined));
      box.show();
    });
    value = box.value;
    box.dispose();
    if (answer !== "entity") return answer;
    value = (await fromEntity(question.title)) ?? value;
  }
}

// Undefined when the questions were closed halfway.
export async function askValues(
  macro: Macro,
  source: string,
  title: string,
  fromEntity: FromEntity,
): Promise<Values | undefined> {
  const list = questions(macro, source);
  const answers = new Map<string, string>();
  for (let index = 0; index < list.length;) {
    const question = list[index];
    const answer = await askOne(
      question,
      answers.get(question.id) ?? question.usual ?? "",
      { title, at: index + 1, of: list.length },
      fromEntity,
    );
    if (!answer) return;
    // Going back keeps what was typed here, for when this question comes again.
    answers.set(question.id, answer.value);
    index += answer.back ? -1 : 1;
  }

  // An untouched default stays one, so it can still use another argument.
  const given = asked(macro).flatMap(({ name, default: usual }) => {
    const value = answers.get("=" + name);
    return value && value !== usual ? [[name, value] as const] : [];
  });
  const positions = answers.get("varargs");
  const names = answers.get("kwargs");
  return {
    arguments: new Map(given),
    ...(positions && { positions }),
    ...(names && { names }),
  };
}
