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
// and there is nothing to say.
const OWN_STATES =
  /\{%[-+]?\s*(?:(?:set|with)\s+(?:\w+\s*,\s*)*states\s*=|for\s+(?:\w+\s*,\s*)*states\s+in\b|(?:macro\s+\w+|call)\s*\([^)]*\bstates\b)/;
const OWN_STATES_YAML = /^\s*(?:-\s+)?states\s*:/m;

// Where an entry of YAML starts: `key:` or `- `. A plain key only, a line of
// a template rarely starts like that.
const YAML_ENTRY = /^\s*(?:-\s|[\w.-]+\s*:(?:\s|$))/;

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
 * Whether a place in YAML sits inside a single quoted string, like
 * `value: '{{ ... }}'`, also one over several lines. One `'` in there ends
 * the string: the replacement takes `"` instead. Read from the start of the
 * entry the place is in. A guess, but a cheap one that fails safe: `"` is
 * fine everywhere but in a double quoted string, and that one it sees.
 */
function inSingleQuotedYaml(text: string, position: number): boolean {
  let entryStart = text.lastIndexOf("\n", position - 1) + 1;
  while (entryStart > 0) {
    const lineEnd = text.indexOf("\n", entryStart);
    const line = text.slice(entryStart, lineEnd < 0 ? undefined : lineEnd);
    if (YAML_ENTRY.test(line)) {
      break;
    }
    const previousLineEnd = entryStart - 1;
    entryStart =
      previousLineEnd === 0
        ? 0
        : text.lastIndexOf("\n", previousLineEnd - 1) + 1;
  }

  let quote: string | undefined;
  for (const character of text.slice(entryStart, position)) {
    if (quote === undefined && (character === "'" || character === '"')) {
      quote = character;
    } else if (character === quote) {
      // `''` inside a single quoted string is one quote: it closes and
      // opens again, and ends up the same.
      quote = undefined;
    }
  }

  return quote === "'";
}

/**
 * Whether a place in a block of Jinja sits inside a string of Jinja, like
 * `{{ 'states.light.kitchen.state' }}`: text, not code. Inside a single
 * quoted YAML string, a `'` of Jinja is written `''`.
 */
function inJinjaString(
  block: string,
  index: number,
  doubledSingleQuotes: boolean,
): boolean {
  let quote: string | undefined;

  for (let at = 0; at < index; at++) {
    const character = block[at];
    if (character === "'" && doubledSingleQuotes && block[at + 1] === "'") {
      at++;
    }

    if (quote === undefined && (character === "'" || character === '"')) {
      quote = character;
    } else if (quote !== undefined && character === "\\") {
      at++;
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
    const singleQuoted = yaml && inSingleQuotedYaml(text, blockStart);

    for (const match of block[0].matchAll(STATES_OBJECT_VALUE)) {
      const [found, before, domain, objectId, state, attribute] = match;
      const index = (match.index ?? 0) + before.length;
      if (
        !domains.has(domain) ||
        inJinjaString(block[0], index, singleQuoted)
      ) {
        continue;
      }

      const from = blockStart + index;
      const quote = singleQuoted ? '"' : "'";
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
