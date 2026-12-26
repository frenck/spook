import { mapping } from "../../protocol/values.ts";
import { blueprint } from "../configuration/blueprints/inputs.ts";
import { blueprintDomain, type Domain } from "../configuration/paths.ts";
import type { Section } from "../configuration/sections.ts";
import type { ConfigurationSymbol } from "../navigation/configuration-symbols.ts";
import { scriptDraftFields } from "../scripts/draft-fields.ts";
import { scriptFieldRange } from "../scripts/field-range.ts";
import { directScript } from "../scripts/identities.ts";
import { macroDefinitions } from "../templates/macros/definitions.ts";
import type { Span } from "../yaml/spans.ts";
import type { Contract } from "./fit.ts";
import type { SubjectKind } from "./words.ts";

// One script, blueprint or macro in a text: where it is and what it asks.
export type Subject = {
  kind: SubjectKind;
  // The key of a script, the path of a blueprint, the name of a macro.
  id: string;
  name: string;
  // Where its line goes.
  at: number;
  // Not there when the text does not say it in a way Spook can be sure of.
  contract?: Contract;
  // Where one of the things it asks is written, or was before it went.
  spanOf(name: string): Span;
};

function firstWord(text: string): Span {
  const word = /^\s*\S+/.exec(text.slice(0, 200))?.[0] ?? "";
  return { start: 0, end: word.length };
}

// The key everything it asks is below, or else the first word of the item.
function listedAt(text: string, key: RegExp): Span {
  const match = key.exec(text);
  if (!match) return firstWord(text);
  const end = match.index + match[0].length;
  return { start: end - match[0].trim().length, end };
}

export function scriptSubject(
  key: string,
  text: string,
  { at = 0, start = 0, name = key } = {},
): Subject {
  const fields = scriptDraftFields(text);
  return {
    kind: "script",
    id: key,
    name,
    at,
    ...(fields && {
      contract: {
        asks: Object.entries(fields).map(([name, field]) => ({
          name,
          required: mapping(field) && field.required === true,
        })),
      },
    }),
    spanOf(name) {
      const span =
        scriptFieldRange(text, name) ?? listedAt(text, /^[ \t]*fields(?=:)/m);
      return { start: start + span.start, end: start + span.end };
    },
  };
}

type Symbols = Pick<
  ConfigurationSymbol,
  "kind" | "id" | "name" | "start" | "end"
>[];

// The first one that starts here or below, of parts from top to bottom.
function firstFrom(parts: Section[], offset: number): Section | undefined {
  let low = 0;
  let high = parts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (parts[middle].start < offset) low = middle + 1;
    else high = middle;
  }
  return parts[low];
}

// The scripts in a YAML file, out of what the rest of the editor read already.
export function scriptSubjects(symbols: Symbols, parts: Section[]): Subject[] {
  const inOrder = [...parts].sort((a, b) => a.start - b.start);
  return symbols.flatMap(({ kind, id, name, start, end }) => {
    if (kind !== "script" || !id || !directScript(id)) return [];
    const below = firstFrom(inOrder, start);
    const part = below && below.start < end ? below : undefined;
    return scriptSubject(id.slice("script.".length), part?.text ?? "", {
      at: start,
      name,
      start: part?.start,
    });
  });
}

export function blueprintSubject(
  path: string,
  text: string,
): Subject | undefined {
  const domain = blueprintDomain(path);
  if (!domain) return;
  const definition = blueprint(text);
  const inputs = definition?.domain === domain ? definition.inputs : undefined;
  return {
    kind: "blueprint",
    id: path.slice("blueprints/".length),
    name: definition?.name ?? path,
    at: 0,
    ...(inputs && {
      contract: {
        asks: [...inputs].map(([name, { required }]) => ({ name, required })),
      },
    }),
    spanOf: (name) => inputs?.get(name) ?? listedAt(text, /^[ \t]*input(?=:)/m),
  };
}

// Splits the id again into where Home Assistant looks for the blueprint.
export function blueprintPlace(id: string) {
  const slash = id.indexOf("/");
  return { domain: id.slice(0, slash) as Domain, path: id.slice(slash + 1) };
}

export function macroSubjects(text: string): Subject[] {
  return macroDefinitions(text).map((macro) => ({
    kind: "macro",
    id: macro.name,
    name: macro.name,
    at: macro.start,
    contract: {
      asks: macro.parameters.map((parameter) => ({
        name: parameter.name,
        required: parameter.default === undefined,
      })),
      anyPosition: macro.varargs,
      anyName: macro.kwargs,
    },
    spanOf: (name) =>
      macro.parameters.find((item) => item.name === name) ?? macro,
  }));
}
