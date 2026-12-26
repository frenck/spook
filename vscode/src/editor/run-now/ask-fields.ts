import {
  InputBoxValidationSeverity,
  type QuickInput,
  type QuickInputButton,
  QuickInputButtons,
  type QuickPickItem,
  ThemeIcon,
  window,
} from "vscode";

import { t, withoutLinks } from "../../i18n.ts";
import { selectorKind } from "../completion/action-fields.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  type Choice,
  fieldChoices,
  fieldHint,
  type FieldValue,
  isTemplate,
  pickedChoice,
  readField,
  type ScriptField,
  startText,
  valueLines,
  type Way,
} from "./fields.ts";

// What was typed or picked in the box of one field, to show it again after going
// back to it. Only for as long as the question is open.
export type EarlierInput = { typed?: string; picked?: Choice[] };

// The script changed since. What was typed for a field that takes something
// else now is gone: a password would be there to read in a field for text.
export function forgetOthers(
  before: Map<string, EarlierInput>,
  was: ScriptField[],
  now: ScriptField[],
) {
  const takes = ({ key, selector }: ScriptField) =>
    JSON.stringify([key, selector]);
  const known = new Set(was.map(takes));
  const same = new Set(
    now.filter((field) => known.has(takes(field))).map(({ key }) => key),
  );
  for (const key of before.keys()) if (!same.has(key)) before.delete(key);
}

// What a script is called with, and the lines that say so.
export type CallValues = {
  variables: Record<string, unknown>;
  lines: string[];
};

type Answer = { given: FieldValue } | "back" | "elsewhere";

type Question = {
  field: ScriptField;
  title: string;
  hint: string;
  buttons: QuickInputButton[];
  before: Map<string, EarlierInput>;
};

type Row = QuickPickItem & { choice?: Choice };

// Nothing when it is closed. Selecting something in the editor keeps it open, to
// look up what to fill in.
function answered(
  box: QuickInput,
  listen: (resolve: (answer?: Answer) => void) => void,
) {
  box.ignoreFocusOut = true;
  return new Promise<Answer | undefined>((resolve) => {
    listen(resolve);
    box.onDidHide(() => resolve(undefined));
    box.show();
  }).finally(() => box.dispose());
}

const pressed = (button: QuickInputButton): Answer =>
  button === QuickInputButtons.Back ? "back" : "elsewhere";

function rowsOf(field: ScriptField, choices: Choice[]) {
  const { start, multiple, required, selector } = field;
  // It can be written as another type than the choice it is.
  const values = [start?.value ?? []].flat().map(String);
  const known = new Set(choices.map(({ value }) => String(value)));
  // A default outside the filter, or that the home does not have, is still
  // what the script starts with. An example is only that.
  const others =
    selectorKind(selector) && !start?.example
      ? values.filter((value) => !known.has(value) && !isTemplate(value))
      : [];
  const all = [
    ...others.map((value): Choice => ({ value, label: value })),
    ...choices,
  ];

  const rows = all.map((choice): Row => {
    const starts = values.includes(String(choice.value));
    return {
      choice,
      label: choice.label,
      description: choice.description,
      detail:
        [
          starts && (start?.example ? t("Example") : t("Default")),
          choice.detail,
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
      picked: starts,
    };
  });
  const first = rows.filter(({ picked }) => picked);

  // Checking nothing in a list of several is leaving it empty.
  if (!required && !multiple)
    rows.unshift({ label: t("Leave Empty"), alwaysShow: true });
  return { rows, first };
}

function pick(question: Question, choices: Choice[]) {
  const { field, title, hint, buttons, before } = question;
  const { key, multiple, required } = field;
  const picker = window.createQuickPick<Row>();
  picker.title = title;
  picker.placeholder = [
    multiple ? t("Choose one or more values") : t("Choose a value"),
    hint,
  ]
    .filter(Boolean)
    .join(" · ");
  picker.matchOnDescription = picker.matchOnDetail = true;
  picker.buttons = buttons;
  picker.canSelectMany = multiple;

  const { rows, first } = rowsOf(field, choices);
  const earlier = before.get(key)?.picked;
  const chosen = earlier
    ? rows.filter(({ choice }) =>
        earlier.some(({ value }) => value === choice?.value),
      )
    : first;
  picker.items = rows;
  if (multiple) picker.selectedItems = chosen;
  else picker.activeItems = chosen.length ? [chosen[0]] : [rows[0]];

  const selected = () =>
    picker.selectedItems.flatMap(({ choice }) => choice ?? []);
  return answered(picker, (resolve) => {
    picker.onDidTriggerButton((button) => {
      if (multiple) before.set(key, { picked: selected() });
      resolve(pressed(button));
    });
    picker.onDidAccept(() => {
      const picked = selected();
      const nothing = multiple
        ? required && !picked.length
        : !picker.selectedItems.length;
      if (nothing) return;

      before.set(key, { picked });
      resolve({ given: pickedChoice(picked, multiple) });
    });
  });
}

function placeholderFor(way: Way) {
  switch (way) {
    case "text":
      return t("Enter text");
    case "number":
      return t("Enter a number");
    case "time":
      return t("Enter a time, like 07:30.");
    default:
      return t("Enter a YAML value, list or mapping");
  }
}

function type(question: Question, note?: string) {
  const { field, title, hint, buttons, before } = question;
  const { key, way } = field;
  const input = window.createInputBox();
  input.title = title;
  input.prompt = withoutLinks([note, hint].filter(Boolean).join(" · "));
  input.placeholder = placeholderFor(way);
  input.password = field.secret;
  input.buttons = buttons;
  input.value = before.get(key)?.typed ?? startText(field);

  const takesTemplate = way !== "number" && way !== "time";
  const check = () => {
    const read = readField(field, input.value);
    if ("problem" in read) input.validationMessage = read.problem;
    else if (takesTemplate && isTemplate(input.value))
      input.validationMessage = {
        message: t(
          "The script gets this template as text. Home Assistant does not work it out first.",
        ),
        severity: InputBoxValidationSeverity.Info,
      };
    else input.validationMessage = undefined;
    return read;
  };
  // An empty box is not wrong yet: the question is only just there.
  if (input.value) check();

  return answered(input, (resolve) => {
    input.onDidChangeValue(check);
    input.onDidTriggerButton((button) => {
      before.set(key, { typed: input.value });
      resolve(pressed(button));
    });
    input.onDidAccept(() => {
      const read = check();
      if ("problem" in read) return;
      before.set(key, { typed: input.value });
      resolve(read);
    });
  });
}

async function askField(question: Question, home: HomeData) {
  const { field } = question;
  if (field.way !== "pick") return type(question);

  const found = await fieldChoices(field, home);
  if ("choices" in found) return pick(question, found.choices);

  // Then the ID can still be typed, by who knows it.
  const start = isTemplate(field.start?.value) ? undefined : field.start;
  const way = field.multiple ? "yaml" : "text";
  return type(
    { ...question, field: { ...field, way, start } },
    found.none === "nothing"
      ? t("Nothing in your home fits this field. You can type an ID.")
      : t("Spook could not read what is in your home. You can type an ID."),
  );
}

// Asks for the fields of a script, one at a time and in its order. Nothing
// back means that it does not run from here.
export async function askFields(about: {
  name: string;
  fields: ScriptField[];
  home: HomeData;
  before: Map<string, EarlierInput>;
  // The home these answers are for is not there any more.
  lost: () => boolean;
  // Not there for a script that has no editor in Home Assistant.
  elsewhere?: () => void;
}): Promise<CallValues | undefined> {
  const { name, fields, home, before, lost, elsewhere } = about;
  const given = new Map<string, FieldValue>();
  const open: QuickInputButton = {
    iconPath: new ThemeIcon("link-external"),
    tooltip: t("Open in Home Assistant"),
  };

  let index = 0;
  while (index < fields.length) {
    const field = fields[index];
    const answer = await askField(
      {
        field,
        title: [
          name,
          field.name,
          t("{0} of {1}", index + 1, fields.length),
        ].join(" · "),
        hint: fieldHint(field),
        buttons: [
          ...(index ? [QuickInputButtons.Back] : []),
          ...(elsewhere ? [open] : []),
        ],
        before,
      },
      home,
    );
    if (!answer || lost()) return;
    if (answer === "elsewhere") {
      elsewhere?.();
      return;
    }
    if (answer === "back") {
      index--;
      continue;
    }
    given.set(field.key, answer.given);
    index++;
  }

  return {
    variables: Object.fromEntries(
      [...given].flatMap(([key, { value }]) =>
        value === undefined ? [] : [[key, value]],
      ),
    ),
    lines: valueLines(fields, given),
  };
}
