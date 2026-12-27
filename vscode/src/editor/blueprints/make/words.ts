import { countText, listText, t } from "../../../i18n.ts";
import { readableKey } from "../../home/domain-names.ts";
import type { BlueprintKind } from "../catalog.ts";
import type { Left } from "./blueprint.ts";
import { type Candidate, isThing } from "./candidates.ts";
import type { HomeSpecific } from "./fixed.ts";
import type { Details } from "./inputs.ts";

// What this is called here. An ID says enough when there is no name.
export function nameOf({ kind, value }: Candidate, home?: Details) {
  const known = isThing(kind) && home?.name(kind, String(value));
  return known || valueText({ kind, value });
}

// The name of a secret may be read, a password in the YAML may not.
export function valueText({ kind, value }: Pick<Candidate, "kind" | "value">) {
  if (kind === "secret")
    return String(value).startsWith("!secret ") ? String(value) : "••••••";
  if (typeof value !== "object" || !value) return String(value);
  return Object.entries(value)
    .map(([unit, amount]) => `${unit}: ${amount}`)
    .join(", ");
}

const kinds: Record<Candidate["kind"], () => string> = {
  entity: () => t("Entity"),
  device: () => t("Device"),
  area: () => t("Area"),
  floor: () => t("Floor"),
  label: () => t("Label"),
  time: () => t("Time of day"),
  duration: () => t("Duration"),
  brightness: () => t("Brightness"),
  temperature: () => t("Temperature"),
  threshold: () => t("Threshold"),
  secret: () => t("Password or secret"),
};

export const kindName = (kind: Candidate["kind"]) => kinds[kind]();

// What a value is for, in the word of the YAML it is in.
export function settingName({ kind, field }: Candidate) {
  const name = readableKey(field);
  return name && !isThing(kind)
    ? `${kindName(kind)} (${name})`
    : kindName(kind);
}

export function linesText(lines: number[]) {
  const each = [...new Set(lines)].map(String);
  return countText(each.length, "Line {1}", "Lines {1}", listText(each));
}

// Why Spook did not change a place, and what can be done there by hand.
export function leftText({ input, why, variable }: Left) {
  const { id, name, candidate } = input;
  const variableHelp = () =>
    candidate.kind === "entity" && why === "dotted"
      ? t(
          "The template names it with dots. Write that part by hand with the variable {0}, like {1}.",
          id,
          `states(${id})`,
        )
      : t(
          "It is inside a longer text. Change that by hand with the variable {0}, which has the value.",
          id,
        );
  const reasons = {
    key: () =>
      t("It is the name of a setting here, and an input cannot be that."),
    part: () =>
      variable
        ? variableHelp()
        : t(
            "It is inside a longer text, and an input only takes the place of a whole value. A list, with each on its own line, does work.",
          ),
    dotted: () => (variable ? variableHelp() : reasons.no_variables()),
    no_variables: () =>
      t(
        "Home Assistant has no variables for a template here, so an input cannot get to it.",
      ),
    unreadable: () =>
      variable
        ? t(
            "Spook cannot read this template for sure. Change it by hand with the variable {0}, which has the value.",
            id,
          )
        : t("Spook cannot read this template for sure."),
    unsure: () =>
      t(
        "It has the same value, but Spook is not sure that it is the same thing.",
      ),
    text: () => t("Only people read this. It changes nothing in what happens."),
    comment: () => t("This is a comment. Home Assistant skips it."),
  };
  return t(
    "{0} still has {1} here. {2}",
    name,
    valueText(candidate),
    reasons[why](),
  );
}

export function fixedText({ kind, value }: HomeSpecific, home?: Details) {
  const known =
    kind !== "action" &&
    kind !== "webhook" &&
    kind !== "address" &&
    kind !== "secret" &&
    home?.name(kind, value);
  const name = known && known !== value ? `${known} (${value})` : value;
  switch (kind) {
    case "entity":
      return t("The entity {0} is only in your home.", name);
    case "device":
      return t("The device {0} is only in your home.", name);
    case "area":
      return t("The area {0} is only in your home.", name);
    case "floor":
      return t("The floor {0} is only in your home.", name);
    case "label":
      return t("The label {0} is only in your home.", name);
    case "action":
      return t("The action {0} is only in your home.", name);
    case "webhook":
      return t(
        "This is the ID of your webhook. Whoever knows it can start your automation, and nobody else should use the same one.",
      );
    case "address":
      return t("The address {0} only works in your network.", name);
    case "secret":
      return t(
        "This looks like a password or a token. Everybody who gets the blueprint can read it.",
      );
  }
}

export const folderOf = (kind: BlueprintKind) => `blueprints/${kind}`;
