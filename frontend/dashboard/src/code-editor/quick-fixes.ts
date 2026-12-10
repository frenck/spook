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
  /** Whether the replacement is an entity ID, the only kind with a dot. */
  entityId: boolean;
  /**
   * The quote around the wrong text when it was found, or none. Asked
   * again when the button is pressed: the same quotes, or nothing.
   */
  quote?: string;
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
// no brace that starts or ends a template, no line break. And no colon or
// hash: the quotes may be Jinja's inside a plain YAML value, like
// `message: Mode {{ state_attr('sensor.x', 'foo bar') }}`, where `: ` or
// ` #` would end or break the YAML around it. No tab or other control
// character either: what reads as a space is not one.
// eslint-disable-next-line no-control-regex -- control characters are what it keeps out
const SAFE_QUOTED = /^[^'"\\{}:#\u0000-\u001f\u007f]+$/;

// What can stand without quotes, in YAML and in Jinja alike: a name, or an
// entity ID. Each part starts with a letter, as a number after a dot is
// no name to Jinja: `states.sensor.1st_floor` does not read. Only an entity
// ID has a dot: an attribute `foo.bar` after `.attributes.` would read as
// two lookups.
const SAFE_NAME = /^[a-z_]\w*$/i;
const SAFE_ENTITY_ID = /^[a-z_]\w*\.[a-z_]\w*$/i;

// What YAML reads as something other than text when it stands without
// quotes: Home Assistant reads YAML the way PyYAML does, with the booleans
// of YAML 1.1. `y` and `n` too, to be safe.
const YAML_NOT_TEXT = /^(?:true|false|yes|no|on|off|y|n|null)$/i;

// What reading the attributes as a mapping finds before any attribute:
// Jinja tries the method of that name first, so `.attributes.values` is the
// method. Only inside quotes, `['values']`, is it the attribute. The same
// list as `_MAPPING_METHODS` of `templates/reading.py`.
const MAPPING_METHODS = new Set([
  "clear",
  "copy",
  "fromkeys",
  "get",
  "items",
  "keys",
  "pop",
  "popitem",
  "setdefault",
  "update",
  "values",
]);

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

  // Only a finding on exactly the wrong text. One on a whole template may
  // come from somewhere else in it, like a variable that holds the ID,
  // while the same text elsewhere is only text.
  const { from, to } = finding;
  if (text.slice(from, to) !== written) {
    return undefined;
  }

  const fix = {
    from,
    to,
    written,
    replacement,
    entityId: finding.key.startsWith("unknown_entity"),
    quote: quoteAround(text, from, to),
  };
  return fitsAt(text, fix) ? fix : undefined;
}

/**
 * Whether the replacement still fits where the wrong text is in `text`:
 * the text is there, on its own, and the replacement reads as the same
 * kind of value there. Asked again when the button is pressed, as the
 * text may have changed around it since, like its quotes taken away.
 */
export function fitsAt(text: string, fix: QuickFix): boolean {
  const { from, written, replacement } = fix;
  const to = from + written.length;
  if (
    text.slice(from, to) !== written ||
    !standsAlone(text, from, written.length)
  ) {
    return false;
  }

  // The quotes as they were when it was found: taken away, or the text
  // in them grown, like `'brightnes-extra'`, and it is another value.
  const quote = quoteAround(text, from, to);
  if (fix.quote !== undefined && quote !== fix.quote) {
    return false;
  }
  if (quote) {
    return SAFE_QUOTED.test(replacement);
  }

  // After a dot, a name of a mapping method is that method, not the
  // attribute.
  if (text[from - 1] === "." && MAPPING_METHODS.has(replacement)) {
    return false;
  }

  const plain = fix.entityId ? SAFE_ENTITY_ID : SAFE_NAME;
  return plain.test(replacement) && !YAML_NOT_TEXT.test(replacement);
}

/** The quote right around a piece of text, or nothing when it has none. */
function quoteAround(text: string, from: number, to: number): string {
  const quote = text[from - 1];
  return (quote === "'" || quote === '"') && text[to] === quote ? quote : "";
}

/** Whether a piece of text is not part of a longer name around it. */
function standsAlone(text: string, at: number, length: number): boolean {
  // A dash too: `brightnes-extra` is one plain YAML value.
  return (
    !/[\w-]/.test(text[at - 1] ?? "") && !/[\w-]/.test(text[at + length] ?? "")
  );
}
