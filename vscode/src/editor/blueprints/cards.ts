import { MarkdownString } from "vscode";

import { countText, t } from "../../i18n.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import {
  type BlueprintInput,
  type InstalledBlueprint,
  selectorType,
} from "./catalog.ts";

export type BlueprintCard = {
  icon: "file-code" | "symbol-parameter";
  title: string;
  lines: string[];
};

function shortValue(value: unknown) {
  let text: string | undefined;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    // An alias can make a value a part of itself, and that has no end.
    return;
  }
  if (text === undefined) return;
  return text.length > 120 ? text.slice(0, 119) + "…" : text;
}

export function inputCard(input: BlueprintInput): BlueprintCard {
  const lines = [
    input.name === input.id ? input.id : input.name + " · " + input.id,
  ];
  const facts = [
    selectorType(input),
    input.section,
    input.hidden
      ? t("Hidden by current settings")
      : input.required
        ? t("Required")
        : t("Optional"),
  ].filter(Boolean);
  lines.push(facts.join(" · "));
  if ("default" in input) {
    const value = shortValue(input.default);
    if (value !== undefined) lines.push(t("Default: {0}", value));
  }
  if (input.description) lines.push(input.description.slice(0, 400));
  return { icon: "symbol-parameter", title: t("Blueprint input"), lines };
}

export function blueprintCard(item: InstalledBlueprint): BlueprintCard {
  const lines = [item.name, item.path];
  const required = item.inputs.filter((input) => input.required).length;
  lines.push(
    required
      ? countText(
          item.inputs.length,
          "{0} input, {1} required",
          "{0} inputs, {1} required",
          required,
        )
      : countText(item.inputs.length, "{0} input", "{0} inputs"),
  );
  if (item.description) lines.push(item.description.slice(0, 400));
  return { icon: "file-code", title: t("Blueprint"), lines };
}

// Hover reads the document as it is. A document that does not parse cleanly
// has no use_blueprint to explain.
export function blueprintHover(
  text: string,
  offset: number,
  installed: Map<string, InstalledBlueprint>,
): ({ start: number; end: number } & { card: BlueprintCard }) | undefined {
  if (!text.includes("use_blueprint")) return;
  const item = instance(text);
  if (!item) return;
  const target = installed.get(item.path);
  if (item.start <= offset && offset <= item.end) {
    const card: BlueprintCard = target
      ? blueprintCard(target)
      : {
          icon: "file-code",
          title: t("Blueprint"),
          lines: [item.path, t("Not installed in this Home Assistant.")],
        };
    return { start: item.start, end: item.end, card };
  }
  if (!target) return;
  for (const [id, span] of item.inputs) {
    if (offset < span.start || offset > span.end) continue;
    const input = target.inputs.find((field) => field.id === id);
    if (input) return { ...span, card: inputCard(input) };
    return;
  }
}

export function blueprintMarkdown(card: BlueprintCard) {
  const body = new MarkdownString(
    "$(" + card.icon + ") **" + card.title + "**",
    true,
  );
  for (const line of card.lines) {
    body.appendMarkdown("\n\n");
    body.appendText(line);
  }
  return body;
}
