/**
 * A Replace button on what Spook's template checks find, when the finding
 * comes with one replacement that is certain: an entity ID Spook saw being
 * renamed, and the attribute or state an entity has that is the one
 * written, up to a typo.
 *
 * Nothing here guesses. What to put in comes from Home Assistant, and only
 * from these: Spook's rename log (`renamed_to`), an entity ID written with
 * capitals whose lower case exists, and the suggestion of an attribute or
 * a state, which Spook only makes when it is near certain (`suggest_name`
 * in `references/attribute_checking.py`). A `did_you_mean` that is a
 * guess by likeness gets no button: it can point at another door.
 *
 * The button replaces the wrong text and nothing else: inside its quotes,
 * or as the plain value it is. A replacement that would read as something
 * else there gets no button: a quote in a quoted string, or `off` as a
 * plain YAML value, which YAML reads as false. A wrong replacement is
 * worse than none.
 */
import type { TemplateCheckFinding } from "@spook/shared/websocket/template-check";

/** What goes where: the wrong text, and what replaces it. */
export interface QuickFix {
  from: number;
  to: number;
  written: string;
  replacement: string;
}

// The placeholder of each finding that holds the wrong text, and the one
// that holds what replaces it.
const REPLACEMENTS: Record<string, { written: string; replacement: string }> = {
  unknown_entity_renamed_to: {
    written: "entity_id",
    replacement: "renamed_to",
  },
  unknown_entity_renamed: { written: "entity_id", replacement: "did_you_mean" },
  unknown_attribute_suggestion: {
    written: "attribute",
    replacement: "suggestion",
  },
  unknown_state_suggestion: { written: "state", replacement: "suggestion" },
};

// What can go inside a quoted string, of YAML or of Jinja, and still be the
// same string: no quote that would end it, no backslash that would escape,
// no brace that starts or ends a template, no line break.
const SAFE_QUOTED = /^[^'"\\{}\r\n]+$/;

// What can stand without quotes, in YAML and in Jinja alike: a name, or an
// entity ID. Each part starts with a letter, as a number after a dot is
// no name to Jinja: `states.sensor.1st_floor` does not read.
const SAFE_PLAIN = /^[a-z_]\w*(?:\.[a-z_]\w*)?$/i;

// What YAML reads as something other than text when it stands without
// quotes: Home Assistant reads YAML the way PyYAML does, with the booleans
// of YAML 1.1. `y` and `n` too, to be safe.
const YAML_NOT_TEXT = /^(?:true|false|yes|no|on|off|y|n|null)$/i;

/** A finding's fix, when it has one that is certain. */
export function quickFix(
  finding: TemplateCheckFinding,
  text: string,
): QuickFix | undefined {
  const names = REPLACEMENTS[finding.key];
  const written = names && finding.placeholders?.[names.written];
  const replacement = names && finding.placeholders?.[names.replacement];
  if (
    typeof written !== "string" ||
    typeof replacement !== "string" ||
    !written ||
    !replacement ||
    written === replacement
  ) {
    return undefined;
  }

  // A likeness is a guess. Only the same entity ID in lower case is certain:
  // Home Assistant has no entity IDs with capitals.
  if (
    finding.key === "unknown_entity_renamed" &&
    replacement !== written.toLowerCase()
  ) {
    return undefined;
  }

  const from = foundOnce(text, written, finding.from, finding.to);
  if (from === undefined) {
    return undefined;
  }

  const to = from + written.length;
  const quote = text[from - 1];
  const quoted = (quote === "'" || quote === '"') && text[to] === quote;
  const fits = quoted
    ? SAFE_QUOTED.test(replacement)
    : SAFE_PLAIN.test(replacement) && !YAML_NOT_TEXT.test(replacement);

  return fits ? { from, to, written, replacement } : undefined;
}

/**
 * Where the wrong text is in the range of a finding. The whole range when
 * it is that text, as most findings are. A range that holds more, like a
 * whole template, only when the text is in there exactly once, as a whole:
 * `light.hall` in `light.hallway` is not it.
 */
function foundOnce(
  text: string,
  written: string,
  from: number,
  to: number,
): number | undefined {
  if (text.slice(from, to) === written) {
    return standsAlone(text, from, written.length) ? from : undefined;
  }

  let found: number | undefined;
  for (
    let at = text.indexOf(written, from);
    at >= 0 && at + written.length <= to;
    at = text.indexOf(written, at + 1)
  ) {
    if (!standsAlone(text, at, written.length)) {
      continue;
    }
    if (found !== undefined) {
      return undefined;
    }
    found = at;
  }

  return found;
}

/** Whether a piece of text is not part of a longer name around it. */
function standsAlone(text: string, at: number, length: number): boolean {
  return !/\w/.test(text[at - 1] ?? "") && !/\w/.test(text[at + length] ?? "");
}
