/**
 * `states.light.kitchen.state` and `states.light.kitchen.attributes.name`
 * in a template, and what says the same better: `states('light.kitchen')`
 * and `state_attr('light.kitchen', 'name')`.
 *
 * The object form fails while the entity does not exist, at startup for
 * one. The functions say `unknown` and `None`. Home Assistant's
 * documentation asks for the functions. Only the two forms a function
 * replaces one to one: the rest of the object, like `.last_changed`, has no
 * function, and stays quiet.
 */
import type { HomeAssistant } from "@spook/shared/hass";

/** One place to say it, and what goes there instead. */
export interface StatesHint {
  from: number;
  to: number;
  entityId: string;
  replacement: string;
}

// The inside of `{{ }}` and `{% %}`, also of one not closed yet: it is being
// typed. Comments, `{# #}`, are left alone.
const JINJA_BLOCK = /\{\{[\s\S]*?(?:\}\}|$)|\{%[\s\S]*?(?:%\}|$)/g;

// Not after a dot or a letter: `trigger.states.light.x.state` is something
// else. Without a lookbehind, which Safari learned only in 16.4: the first
// group is what comes before. Not before a call either:
// `attributes.get('brightness')` is a method of the attributes.
const STATES_OBJECT_VALUE =
  /(^|[^\w.])states\.([a-z0-9_]+)\.([a-z0-9_]+)\.(?:(state)|attributes\.([a-z0-9_]+))(?!\w|\s*\()/g;

// A template that makes its own `states`: a variable, a loop, an argument of
// a macro, or a variable of the YAML around it. Then `states.` is that one,
// and there is nothing to say. Also as one of several names, like
// `{% for states, label in pairs %}`.
const OWN_STATES =
  /\{%[-+]?\s*(?:(?:set|with)\s+\(?(?:\w+\s*,\s*)*states\s*(?:,\s*\w+\s*)*\)?\s*=|for\s+\(?(?:\w+\s*,\s*)*states\s*(?:,\s*\w+\s*)*\)?\s+in\b|(?:macro\s+\w+|call)\s*\([^)]*\bstates\b)/;
const OWN_STATES_YAML = /^\s*(?:-\s+)?states\s*:/m;

type Quote = "'" | '"';

// What comes before the value on a line of YAML: the indentation, the `- `
// of a list, and the key.
const YAML_BEFORE_VALUE =
  /^ *(?:-\s+)*(?:(?:[^\s#'"?:,[\]{}-][^#]*?|"[^"]*"|'[^']*')\s*:(?:\s+|$))?/;

/**
 * A domain counts when something of it runs here: an entity, or an action.
 * That keeps a variable that happens to be called like a domain out, and an
 * entity that is missing in.
 */
export function knownDomains(
  hass: Pick<HomeAssistant, "states"> & { services?: object },
): Set<string> {
  const domains = new Set<string>();
  for (const entityId of Object.keys(hass.states)) {
    domains.add(entityId.split(".", 1)[0]);
  }
  for (const domain of Object.keys(hass.services ?? {})) {
    domains.add(domain);
  }
  return domains;
}

/**
 * The quote of the YAML string a place sits in, if it sits in one. Read from
 * the top: a quoted string opens only where a value starts, so a `'` in
 * plain text, or a `- ` on a line inside a string, are just text. Block
 * scalars (`|` and `>`) are skipped whole. Flow collections, like
 * `[a, 'b']`, are not read, and count as plain.
 */
function yamlQuoteAt(text: string, position: number): Quote | undefined {
  // The indentation of the key of a block scalar the lines are in.
  let blockIndent = -1;

  for (let lineStart = 0; lineStart < position;) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    const indent = line.length - line.trimStart().length;

    if (blockIndent >= 0 && (!line.trim() || indent > blockIndent)) {
      lineStart = lineEnd + 1;
      continue;
    }
    blockIndent = -1;

    const valueStart = lineStart + YAML_BEFORE_VALUE.exec(line)![0].length;
    const first = text[valueStart];
    if (valueStart >= position) {
      return undefined;
    }

    if (first === "|" || first === ">") {
      blockIndent = indent;
    }

    if (first !== "'" && first !== '"') {
      lineStart = lineEnd + 1;
      continue;
    }

    // In a single quoted string `''` is a quote, in a double quoted one
    // `\"` is.
    let at = valueStart + 1;
    for (; at < text.length; at++) {
      if (at >= position) {
        return first;
      }
      if (first === '"' && text[at] === "\\") {
        at++;
      } else if (text[at] === first) {
        if (first === "'" && text[at + 1] === "'") {
          at++;
        } else {
          break;
        }
      }
    }

    const nextNewline = text.indexOf("\n", at);
    if (nextNewline < 0) {
      return undefined;
    }
    lineStart = nextNewline + 1;
  }

  return undefined;
}

/**
 * Whether a place in a block of Jinja sits inside a string of Jinja, like
 * `{{ 'states.light.kitchen.state' }}`: text, not code. Inside a quoted
 * YAML string, a quote of Jinja is written `''` or `\"`.
 */
function inJinjaString(
  block: string,
  index: number,
  yamlQuote: Quote | undefined,
): boolean {
  let quote: string | undefined;

  for (let at = 0; at < index; at++) {
    let character = block[at];
    if (yamlQuote === "'" && character === "'" && block[at + 1] === "'") {
      at++;
    } else if (
      yamlQuote === '"' &&
      character === "\\" &&
      block[at + 1] === '"'
    ) {
      character = '"';
      at++;
    } else if (quote !== undefined && character === "\\") {
      at++;
      continue;
    }

    if (quote === undefined && (character === "'" || character === '"')) {
      quote = character;
    } else if (character === quote) {
      quote = undefined;
    }
  }

  return quote !== undefined;
}

/** Every place in a template that a function says better. */
export function findStatesHints(
  text: string,
  domains: Set<string>,
  yaml = false,
): StatesHint[] {
  const hints: StatesHint[] = [];
  if (OWN_STATES.test(text) || (yaml && OWN_STATES_YAML.test(text))) {
    return hints;
  }

  for (const block of text.matchAll(JINJA_BLOCK)) {
    const blockStart = block.index ?? 0;
    const yamlQuote = yaml ? yamlQuoteAt(text, blockStart) : undefined;

    for (const match of block[0].matchAll(STATES_OBJECT_VALUE)) {
      const [found, before, domain, objectId, state, attribute] = match;
      const index = (match.index ?? 0) + before.length;
      if (!domains.has(domain) || inJinjaString(block[0], index, yamlQuote)) {
        continue;
      }

      const from = blockStart + index;
      // A `'` would end a single quoted YAML string.
      const quote = yamlQuote === "'" ? '"' : "'";
      const entityId = `${domain}.${objectId}`;
      const replacement = state
        ? `states(${quote}${entityId}${quote})`
        : `state_attr(${quote}${entityId}${quote}, ${quote}${attribute}${quote})`;

      hints.push({
        from,
        to: from + found.length - before.length,
        entityId,
        replacement,
      });
    }
  }

  return hints;
}
