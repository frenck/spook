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
// typed. Comments, `{# #}`, are blanked before.
export const JINJA_BLOCK = /\{\{[\s\S]*?(?:\}\}|$)|\{%[\s\S]*?(?:%\}|$)/g;

// Not after a dot or a letter: `trigger.states.light.x.state` is something
// else. Without a lookbehind, which Safari learned only in 16.4: the first
// group is what comes before. Not before a call either:
// `attributes.get('brightness')` is a method of the attributes.
const STATES_OBJECT_VALUE =
  /(^|[^\w.])states\.([a-z0-9_]+)\.([a-z0-9_]+)\.(?:(state)|attributes\.([a-z0-9_]+))(?!\w|\s*\()/g;

// A template that makes its own `states` or `state_attr`: a variable, a
// loop, a macro or an argument of one, or a variable of the YAML around it.
// Then `states.` is that one, or the replacement would call that one, and
// there is nothing to say. Also as one of several names, like
// `{% for states, label in pairs %}`, and as a block, filtered or not,
// like `{% set states | upper %}...{% endset %}`.
export function ownDefinition(names: string): RegExp {
  const name = `(?:${names})`;
  return new RegExp(
    String.raw`\{%[-+]?\s*(?:set\s+\(?(?:\w+\s*,\s*)*${name}\s*(?:,\s*\w+\s*)*\)?\s*=|set\s+${name}\s*(?:\|[^%]*)?[-+]?%\}|with\s[^%]*?\b${name}\s*=(?!=)|for\s+\(?(?:\w+\s*,\s*)*${name}\s*(?:,\s*\w+\s*)*\)?\s+in\b|macro\s+${name}\b|(?:macro\s+\w+|call)\s*\([^)]*\b${name}\b)`,
  );
}

/** The same, as a variable of the YAML around the template. */
export function ownYamlVariable(names: string): RegExp {
  return new RegExp(String.raw`^\s*(?:-\s+)?(?:${names})\s*:`, "m");
}

const OWN_STATES = ownDefinition("states|state_attr");
const OWN_STATES_YAML = ownYamlVariable("states|state_attr");

// What Jinja leaves out or prints as it is: a comment, and `{% raw %}` up
// to `{% endraw %}`.
export const RAW_BLOCK =
  /\{#[\s\S]*?(?:#\}|$)|\{%[-+]?\s*raw\s*[-+]?%\}[\s\S]*?(?:\{%[-+]?\s*endraw\s*[-+]?%\}|$)/g;

export type Quote = "'" | '"';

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
 * Where the quoted YAML string opening at `start` closes, or -1 when
 * `position` sits inside it. In a single quoted string `''` is a quote, in a
 * double quoted one `\"` is.
 */
function quotedEnd(text: string, start: number, position: number): number {
  const quote = text[start];

  for (let at = start + 1; at < text.length; at++) {
    if (at >= position) {
      return -1;
    }
    if (quote === '"' && text[at] === "\\") {
      at++;
    } else if (text[at] === quote) {
      if (quote !== "'" || text[at + 1] !== "'") {
        return at;
      }
      at++;
    }
  }

  return text.length;
}

/**
 * Where the flow collection (`[a, 'b']` or `{a: 'b'}`) opening at `start`
 * closes. A quote it holds opens only where a value starts: after the
 * bracket, a comma or a colon. -1 when `position` sits in a quoted string of
 * it, and that quote in `inside`.
 */
function flowEnd(
  text: string,
  start: number,
  position: number,
  inside: { quote?: Quote },
): number {
  let depth = 0;
  let valueCanStart = true;

  for (let at = start; at < text.length; at++) {
    if (at >= position) {
      return -1;
    }

    const character = text[at];
    if ((character === "'" || character === '"') && valueCanStart) {
      const end = quotedEnd(text, at, position);
      if (end < 0) {
        inside.quote = character;
        return -1;
      }
      at = end;
      valueCanStart = false;
      continue;
    }

    if (character === "[" || character === "{") {
      depth++;
    } else if (character === "]" || character === "}") {
      depth--;
      if (depth === 0) {
        return at;
      }
    }

    if (/\S/.test(character)) {
      valueCanStart = "[{,:".includes(character);
    }
  }

  return text.length;
}

/**
 * The quote of the YAML string a place sits in, if it sits in one. Read from
 * the top: a quoted string opens only where a value starts, so a `'` in
 * plain text, or a `- ` on a line inside a string, are just text. Block
 * scalars (`|` and `>`) are skipped whole.
 */
export function yamlQuoteAt(text: string, position: number): Quote | undefined {
  return yamlQuoteReader(text)(position);
}

/**
 * `yamlQuoteAt` for one text, asked about places further and further in.
 * The lines read for one place are not read again for the next: a text
 * with many templates is read from the top once. A place before the last
 * one is read from the top again.
 */
export function yamlQuoteReader(
  text: string,
): (position: number) => Quote | undefined {
  // Where the next line to read starts, and the column the lines of a block
  // scalar are deeper than: its key, or the `-` of the list item it is.
  let lineStart = 0;
  let blockIndent = -1;
  let last = 0;

  return (position) => {
    if (position < last) {
      lineStart = 0;
      blockIndent = -1;
    }
    last = position;
    return readOn(position);
  };

  function readOn(position: number): Quote | undefined {
    for (; lineStart < position;) {
      const newline = text.indexOf("\n", lineStart);
      const lineEnd = newline < 0 ? text.length : newline;
      const line = text.slice(lineStart, lineEnd);
      const indent = line.length - line.trimStart().length;

      if (blockIndent >= 0 && (!line.trim() || indent > blockIndent)) {
        lineStart = lineEnd + 1;
        continue;
      }
      blockIndent = -1;

      const [beforeValue] = YAML_BEFORE_VALUE.exec(line)!;
      const valueStart = lineStart + beforeValue.length;
      if (valueStart >= position) {
        return undefined;
      }

      const first = text[valueStart];
      let end = lineEnd;
      if (first === "|" || first === ">") {
        const [markers] = /^ *(?:-\s+)*/.exec(line)!;
        blockIndent =
          beforeValue.length > markers.length
            ? markers.length
            : markers.trimEnd().length - 1;
      } else if (first === "'" || first === '"') {
        end = quotedEnd(text, valueStart, position);
        if (end < 0) {
          return first;
        }
      } else if (first === "[" || first === "{") {
        const inside: { quote?: Quote } = {};
        end = flowEnd(text, valueStart, position, inside);
        if (end < 0) {
          return inside.quote;
        }
      }

      const nextNewline = text.indexOf("\n", end);
      if (nextNewline < 0) {
        return undefined;
      }
      lineStart = nextNewline + 1;
    }

    return undefined;
  }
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

  // Comments and the text of `{% raw %}` are blanked, keeping every
  // position.
  const code = text.replace(RAW_BLOCK, (raw) => " ".repeat(raw.length));

  for (const block of code.matchAll(JINJA_BLOCK)) {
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
