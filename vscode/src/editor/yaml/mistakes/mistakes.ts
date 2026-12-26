import { countText, t } from "../../../i18n.ts";
import type { YamlDocument } from "../parse.ts";
import { syntaxMessage } from "../syntax-message.ts";
import { findRepairs, type FoundRepair } from "./find.ts";
import type { Shape } from "./fits.ts";
import type { Line } from "./lines.ts";
import { previous } from "./repairs.ts";

export type Mistake = {
  start: number;
  end: number;
  message: string;
  // What the parser says about it, when Spook has nothing better.
  original?: string;
  // Does exactly what the message says.
  fix?: {
    title: string;
    edits: { start: number; end: number; text: string }[];
  };
  // How many lines below it the parser needs to see that there is a mistake.
  evidence?: number;
};

const kinds: Record<string, "trigger" | "condition" | "action" | "card"> = {
  trigger: "trigger",
  triggers: "trigger",
  wait_for_trigger: "trigger",
  condition: "condition",
  conditions: "condition",
  if: "condition",
  while: "condition",
  until: "condition",
  and: "condition",
  or: "condition",
  not: "condition",
  action: "action",
  actions: "action",
  sequence: "action",
  then: "action",
  else: "action",
  default: "action",
  parallel: "action",
  cards: "card",
};

function addDash({ repair, lines }: FoundRepair) {
  let above = previous(lines, repair.line);
  while (
    above !== undefined &&
    (lines[above].indent > repair.to ||
      (lines[above].indent === repair.to && lines[above].kind !== "key"))
  )
    above = previous(lines, above);
  const parent = above === undefined ? undefined : lines[above].key;
  switch (parent === undefined ? undefined : kinds[parent]) {
    case "trigger":
      return t("Start this trigger with a dash.");
    case "condition":
      return t("Start this condition with a dash.");
    case "action":
      return t("Start this action with a dash.");
    case "card":
      return t("Start this card with a dash.");
    default:
      return t("Start this line with a dash.");
  }
}

// Where a line belongs, in the words of the lines above it.
function belongs({ repair: { line, to }, lines }: FoundRepair) {
  if (!to) return t("It belongs at the beginning of the line.");
  const row = lines[line].kind === "item";
  for (
    let above = previous(lines, line);
    above !== undefined;
    above = previous(lines, above)
  ) {
    const { indent, column, key, kind } = lines[above];
    const besides = kind === "item" ? column : indent;
    if (!row && besides === to && key)
      return countText(
        to,
        "Line it up with “{1}”, at {0} space.",
        "Line it up with “{1}”, at {0} spaces.",
        key,
      );
    if (indent < to || (row && kind === "key" && indent === to)) {
      if (!key) break;
      return countText(
        to,
        "It belongs under “{1}”, at {0} space.",
        "It belongs under “{1}”, at {0} spaces.",
        key,
      );
    }
  }
  return countText(to, "It belongs at {0} space.", "It belongs at {0} spaces.");
}

function describe(found: FoundRepair) {
  const { kind, from, to, placed } = found.repair;
  const others = placed.length - 1;
  const more =
    others && kind !== "dash"
      ? " " +
        countText(
          others,
          "The same goes for {0} line below it.",
          "The same goes for {0} lines below it.",
        )
      : "";
  if (kind === "space")
    return {
      message: t("Put a space after the dash.") + more,
      title: t("Add a space after the dash"),
    };
  if (kind === "spaces")
    return {
      message: t("Put only one space after the dash."),
      title: t("Leave one space after the dash"),
    };
  if (kind === "dash")
    return { message: addDash(found), title: t("Add the dash") };
  const wrong =
    from > to
      ? countText(
          from - to,
          "This line has {0} space too many.",
          "This line has {0} spaces too many.",
        )
      : countText(
          to - from,
          "This line has {0} space too few.",
          "This line has {0} spaces too few.",
        );
  return {
    message: `${wrong} ${belongs(found)}${more}`,
    title:
      from > to
        ? countText(from - to, "Take away {0} space", "Take away {0} spaces")
        : countText(to - from, "Add {0} space", "Add {0} spaces"),
  };
}

// Only the spaces and the dash change, so leave the rest of the line alone.
function lineEdit({ start, text }: Line, next: string) {
  let same = 0;
  while (
    same < Math.min(text.length, next.length) &&
    text.at(-1 - same) === next.at(-1 - same)
  )
    same++;
  return {
    start,
    end: start + text.length - same,
    text: next.slice(0, next.length - same),
  };
}

// Everything that is wrong with this text as YAML. When there is one way to put
// a mistake right, it says so on the line itself.
export function yamlMistakes(
  text: string,
  // Without it, every message is the one of the parser.
  shape: Shape | undefined,
  doc?: YamlDocument,
): Mistake[] {
  const { found, errors, original } = findRepairs(text, shape, doc);
  const mistakes = found.map((one): Mistake => {
    const { repair, last } = one;
    const line = original[repair.line];
    const { message, title } = describe(one);
    return {
      start: line.start + line.indent,
      end: line.start + line.text.trimEnd().length,
      message,
      fix: {
        title,
        edits: [...repair.texts].map(([index, next]) =>
          lineEdit(original[index], next),
        ),
      },
      evidence: last - repair.line,
    };
  });
  for (const { code, message, start, end } of errors) {
    const localized = syntaxMessage(code, message);
    mistakes.push({
      start,
      end,
      message: localized,
      ...(localized !== message && { original: message }),
    });
  }
  return mistakes.sort((a, b) => a.start - b.start);
}
