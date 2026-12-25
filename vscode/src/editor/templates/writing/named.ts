import type { CompletionSource } from "../../completion/source.ts";
import type { HomeData } from "../../home/home-data.ts";
import {
  type SpokenState,
  spokenStates,
} from "../../target-insertion/entity-first/states.ts";
import { lineStart } from "../../yaml/lines.ts";
import { templateAround, templatePosition } from "../source.ts";
import { attributeChoices, changeChoices } from "./attributes.ts";
import { countChoices } from "./counts.ts";

type NamedTemplate = { start: number; query: string; quote: string };

export type TemplateChoice = {
  entity: string;
  name: string;
  state?: string;
  code: string;
};

// Where a new expression starts, and the words after it. The "and" of
// "between 18 and 21" belongs to those words.
const words =
  /^.*(?:\{\{[-+]?|\b(?:if|elif|or|else)\b|(?<!\bbetween\s+-?[\d.]+\s*)\band\b|\()\s*(?:not\s+)*(?<!\w)([\p{L}][\p{L}\p{N}_ .<>%°-]*)$/u;

// VS Code closes the brace of an unfinished {% by itself.
const ending = /^\s*(?:$|(?:[-+]?[%}])?\}|\)|(?:and|or|if|else)\b)/;

// These start a template of their own. Nobody means a lamp with them.
const code =
  /^(?:states|trigger|this|repeat|wait|loop|now|not|is|in|true|false|none)\b/i;

// Every line with a space passes here, so look at the line before parsing.
export function namesSomething(before: string, after: string) {
  const query = words.exec(before)?.[1];
  if (!query || !ending.test(after) || code.test(query)) return;
  if (query.trim().length >= 3) return query;
}

// Words about an entity where Jinja expects an expression.
export function namedTemplate(
  source: Pick<CompletionSource, "text" | "jinja">,
  cursor: number,
): NamedTemplate | undefined {
  const { text } = source;
  const line = lineStart(text, cursor);
  const newline = text.indexOf("\n", cursor);
  const after = text.slice(cursor, newline < 0 ? text.length : newline);
  const query = namesSomething(text.slice(line, cursor), after);
  if (!query) return;

  const start = cursor - query.length;
  const position = templatePosition(source, start);
  if (
    !position ||
    position.kind !== "function" ||
    position.quote ||
    position.path ||
    position.method ||
    position.call ||
    position.locals?.has(query.split(/[\s.]/)[0])
  )
    return;

  const { yamlQuote } = templateAround(source, cursor) ?? {};
  return { start, query, quote: yamlQuote === "'" ? '"' : "'" };
}

// Without a default, an unavailable sensor makes the comparison fail instead
// of counting as zero.
function comparison(value: string, { above, below }: SpokenState) {
  const number = value + " | float";
  if (above !== undefined && below !== undefined)
    return above + " < " + number + " < " + below;
  if (above !== undefined) return number + " > " + above;
  if (below !== undefined) return number + " < " + below;
}

export async function templateChoices(
  data: HomeData,
  { query, quote }: NamedTemplate,
): Promise<TemplateChoice[]> {
  const result: TemplateChoice[] = [];
  const plain = new Map<string, string>();
  const literal = (value: string) => quote + value + quote;

  for (const spoken of await spokenStates(data, query)) {
    const { entity, name, value, label, duration, numeric } = spoken;
    // A template only knows the state of this moment.
    if (duration) continue;
    const current = "states(" + literal(entity) + ")";

    if (numeric) {
      const compared = comparison(current, spoken);
      if (compared) result.push({ entity, name, code: compared });
      else
        result.push(
          { entity, name, code: current },
          { entity, name, code: current + " | float(0)" },
        );
      continue;
    }
    if (value === undefined || /['"\\\r\n]/.test(value)) continue;
    result.push({
      entity,
      name,
      state: label ?? value,
      code: "is_state(" + literal(entity) + ", " + literal(value) + ")",
    });
    plain.set(entity, name);
  }

  for (const [entity, name] of plain)
    result.push({ entity, name, code: "states(" + literal(entity) + ")" });
  const [counts, attributes, changes] = await Promise.all([
    countChoices(data, query, quote),
    attributeChoices(data, query, quote),
    changeChoices(data, query, quote),
  ]);
  return [...counts, ...result, ...attributes, ...changes];
}
