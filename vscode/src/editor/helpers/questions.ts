import { window } from "vscode";
import { t } from "../../i18n.ts";

// The settings of a helper, the way the dialog in Home Assistant saves them.
export type Helper = { name: string } & Record<string, unknown>;

type Ask = (id: string) => Promise<Record<string, unknown> | undefined>;

const nameOnly: Ask = async () => ({});

// What a kind needs besides its name. The other settings have a default in
// Home Assistant, and somebody can change those there.
const needs = new Map<string, Ask>([
  ["counter", nameOnly],
  ["input_boolean", nameOnly],
  ["input_button", nameOnly],
  ["input_datetime", askMoment],
  ["input_number", askLimits],
  ["input_select", askOptions],
  ["input_text", nameOnly],
  ["schedule", nameOnly],
  ["timer", nameOnly],
]);

const domainOf = (id: string) => id.split(".")[0];

export function isHelper(id: string) {
  return needs.has(domainOf(id));
}

// Home Assistant takes no other entity IDs than these, for a helper or for
// anything else.
export function possibleId(id: string) {
  const [domain, name] = id.split(".");
  return (
    id.length <= 255 &&
    [domain, name].every((part) => /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(part))
  );
}

export function nameFrom(id: string) {
  const words = id
    .slice(id.indexOf(".") + 1)
    .split("_")
    .filter(Boolean)
    .join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// What somebody would not expect of a helper that was only just made.
export function startsWith(id: string) {
  const domain = domainOf(id);
  if (domain === "schedule")
    return t(
      "It has no times yet, so it stays off until you add them in Home Assistant.",
    );
  if (domain === "timer")
    return t(
      "It has no duration yet. Say how long when you start it, or set one in Home Assistant.",
    );
}

function required(value: string) {
  return value.trim() ? undefined : t("Enter a value.");
}

function numberIn(value: string) {
  const text = value.trim();
  const number = Number(text);
  return text && Number.isFinite(number) ? number : undefined;
}

async function askLimits(id: string) {
  const min = await window.showInputBox({
    title: id,
    prompt: t("The lowest number it can have"),
    value: "0",
    ignoreFocusOut: true,
    validateInput: (value) =>
      numberIn(value) === undefined ? t("Enter a number.") : undefined,
  });
  const lowest = min === undefined ? undefined : numberIn(min);
  if (lowest === undefined) return;

  const max = await window.showInputBox({
    title: id,
    prompt: t("The highest number it can have"),
    value: String(lowest < 100 ? 100 : lowest + 100),
    ignoreFocusOut: true,
    validateInput(value) {
      const number = numberIn(value);
      if (number === undefined) return t("Enter a number.");
      if (number <= lowest)
        return t("Enter a number that is higher than {0}.", lowest);
    },
  });
  const highest = max === undefined ? undefined : numberIn(max);
  if (highest === undefined) return;
  return { min: lowest, max: highest };
}

const optionsIn = (value: string) =>
  value
    .split(",")
    .map((option) => option.trim())
    .filter(Boolean);

async function askOptions(id: string) {
  const answer = await window.showInputBox({
    title: id,
    prompt: t("What somebody can choose, with a comma between them"),
    ignoreFocusOut: true,
    validateInput(value) {
      const options = optionsIn(value);
      if (!options.length) return t("Enter at least one option.");
      const twice = options.find((item, at) => options.indexOf(item) !== at);
      if (twice) return t("“{0}” is there more than once.", twice);
    },
  });
  return answer === undefined ? undefined : { options: optionsIn(answer) };
}

async function askMoment(id: string) {
  const picked = await window.showQuickPick(
    [
      { label: t("Date and time"), has_date: true, has_time: true },
      { label: t("Date"), has_date: true, has_time: false },
      { label: t("Time"), has_date: false, has_time: true },
    ],
    { title: id, placeHolder: t("What does it hold?"), ignoreFocusOut: true },
  );
  return picked && { has_date: picked.has_date, has_time: picked.has_time };
}

// Only what this kind cannot do without. Undefined when somebody stops.
export async function askHelper(id: string): Promise<Helper | undefined> {
  const name = await window.showInputBox({
    title: id,
    prompt: t("The name people see in Home Assistant"),
    value: nameFrom(id),
    ignoreFocusOut: true,
    validateInput: required,
  });
  if (name === undefined) return;
  const settings = await needs.get(domainOf(id))?.(id);
  return settings && { name: name.trim(), ...settings };
}
