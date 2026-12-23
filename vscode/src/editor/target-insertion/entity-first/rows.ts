import { optionItem } from "../../completion/completion-items.ts";
import type { HomeData } from "../../home/home-data.ts";
import { fold } from "../target-blocks.ts";
import { spokenStates, type SpokenState } from "./states.ts";
import { rowKeys, type Spoken } from "./steps.ts";

export type SpokenStateRow = {
  entity: string;
  name: string;
  state: string;
  snippet: string;
};

// Only what comes from someone's home can hold a character that means
// something in a snippet.
function literal(text: string) {
  return text.replace(/[\\$}]/g, "\\$&");
}

export function plainText(value: string) {
  return literal(optionItem({ value }, "").insertText ?? value);
}

type Role = "trigger" | "condition";

function stateLines(choice: SpokenState, role: Role) {
  const { entity, value, above, below, numeric, duration } = choice;
  const lines = [
    `${role}: ${numeric ? "numeric_state" : "state"}`,
    "entity_id: " + entity,
  ];
  if (numeric) {
    if (above !== undefined) lines.push("above: " + above);
    if (below !== undefined) lines.push("below: " + below);
    if (above === undefined && below === undefined)
      lines.push("${1|above,below|}: $2");
  } else
    lines.push((role === "trigger" ? "to: " : "state: ") + plainText(value!));
  if (duration) lines.push("for: " + JSON.stringify(duration));
  return lines;
}

// A row of a list, with the rest of its lines below the first.
export function rowSnippet(lines: string[], indent: string) {
  return "- " + lines.join("\n" + indent + "  ");
}

function nested(key: string, lines: string[]) {
  return [
    key + ":",
    "  - " + lines[0],
    ...lines.slice(1).map((l) => "    " + l),
  ];
}

function summary({
  value,
  label,
  above,
  below,
  numeric,
  duration,
}: SpokenState) {
  const range = [above && "> " + above, below && "< " + below]
    .filter(Boolean)
    .join(", ");
  const state = numeric ? range || "> · <" : (label ?? value!);
  return duration ? state + " · " + duration : state;
}

// A trigger or a condition on an entity, from its name and a state. In a list
// of steps, "wait for" and "if" ask for the same thing.
export async function spokenRows(
  data: HomeData,
  { query, slot }: Spoken,
): Promise<SpokenStateRow[]> {
  const asked = fold(query).trim();
  let about = asked;
  let role: Role = "trigger";
  let block: "wait_for_trigger" | "if" | undefined;
  if (slot.kind === "action") {
    const step = /^(?:(wait (?:for|until))|if) (.+)$/.exec(asked);
    if (!step) return [];
    block = step[1] ? "wait_for_trigger" : "if";
    role = step[1] ? "trigger" : "condition";
    about = step[2];
  } else {
    role = slot.kind;
    if (rowKeys[role].some((key) => key.startsWith(asked))) return [];
  }

  return (await spokenStates(data, about)).map((spoken) => {
    // A numeric condition only knows the value right now. Do not offer the time
    // in the label either.
    const choice =
      spoken.numeric && role === "condition"
        ? { ...spoken, duration: undefined }
        : spoken;
    let lines = stateLines(choice, role);
    if (block) lines = nested(block, lines);
    if (block === "if") lines.push("then:", "  - $0");
    return {
      entity: choice.entity,
      name: choice.name,
      state: summary(choice),
      snippet: rowSnippet(lines, slot.indent),
    };
  });
}
