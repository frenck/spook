import { optionText } from "../../completion/completion-items.ts";
import type { HomeData } from "../../home/home-data.ts";
import { fold } from "../target-blocks.ts";
import { type SpokenState, spokenStates } from "./states.ts";
import { rowKeys, type SpokenQuery } from "./steps.ts";

type SpokenStateRow = {
  entity: string;
  name: string;
  state: string;
  snippet: string;
};

// Only what comes from the home can hold a character that means something in a
// snippet.
function literal(text: string) {
  return text.replace(/[\\$}]/g, "\\$&");
}

export function plainText(value: string) {
  return literal(optionText({ value }, ""));
}

type Role = "trigger" | "condition";

function stateLines(choice: SpokenState, role: Role) {
  const { entity, duration } = choice;
  const lines = [
    `${role}: ${choice.numeric ? "numeric_state" : "state"}`,
    "entity_id: " + entity,
  ];
  if (choice.numeric) {
    const { above, below } = choice;
    if (above !== undefined) lines.push("above: " + above);
    if (below !== undefined) lines.push("below: " + below);
    if (above === undefined && below === undefined)
      lines.push("${1|above,below|}: $2");
  } else
    lines.push(
      (role === "trigger" ? "to: " : "state: ") + plainText(choice.value),
    );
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

function stateSummary(choice: SpokenState) {
  if (!choice.numeric) return choice.label ?? choice.value;
  const { above, below } = choice;
  const range = [above && "> " + above, below && "< " + below];
  return range.filter(Boolean).join(", ") || "> · <";
}

function summary(choice: SpokenState) {
  const state = stateSummary(choice);
  return choice.duration ? state + " · " + choice.duration : state;
}

// A trigger or a condition on an entity, from its name and a state. In a list
// of steps, "wait for" and "if" ask for the same thing.
export async function spokenRows(
  data: HomeData,
  { query, slot }: SpokenQuery,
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
