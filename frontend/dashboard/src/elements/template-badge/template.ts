/**
 * The one template a template badge asks Home Assistant to render.
 *
 * Each field of the badge is a template of its own in the configuration,
 * the way people write them. Asking Home Assistant for each one apart is a
 * subscription a field: five on one badge, and a dashboard full of them
 * adds up fast. So the badge sends them as one. Every field goes into a
 * block of its own, and the template ends in a mapping of what they made:
 *
 *   {% set spook_icon %}mdi:{{ 'fire' if hot else 'snowflake' }}{% endset %}
 *   {{ {"icon": spook_icon} | to_json }}
 *
 * Home Assistant parses what a template renders: a mapping arrives as an
 * object. The price: a field that fails fails them all, and a change that
 * one field reads renders every field again. For a few short fields on a
 * badge, that is nothing.
 */

/** The fields that take a template, in the order the badge renders them. */
export const TEMPLATE_FIELDS = [
  "icon",
  "color",
  "content",
  "label",
  "picture",
  "visible",
] as const;

export type TemplateField = (typeof TEMPLATE_FIELDS)[number];

/** What the fields rendered to, trimmed. A field that is not set is not in it. */
export type TemplateValues = Partial<Record<TemplateField, string>>;

/** A field as YAML can hand it: `visible: false` is not text, but means it. */
type FieldValue = string | number | boolean | null | undefined;

type FieldSource = Partial<Record<TemplateField, FieldValue>>;

const fieldText = (value: FieldValue): string | undefined =>
  value === undefined || value === null || value === ""
    ? undefined
    : String(value);

/** The fields that are set, with their text. */
const setFields = (config: FieldSource): [TemplateField, string][] =>
  TEMPLATE_FIELDS.flatMap((field) => {
    const text = fieldText(config[field]);
    return text === undefined ? [] : [[field, text] as [TemplateField, string]];
  });

const looksLikeTemplate = (text: string): boolean => /\{[{%#]/.test(text);

/**
 * Whether any field is a template. A badge of plain text needs nothing from
 * Home Assistant, and asks nothing.
 */
export const hasTemplate = (config: FieldSource): boolean =>
  setFields(config).some(([, text]) => looksLikeTemplate(text));

/** The fields as they are written, for a badge without a template. */
export const plainValues = (config: FieldSource): TemplateValues =>
  Object.fromEntries(
    setFields(config).map(([field, text]) => [field, text.trim()]),
  );

/** The one template that renders every field that is set. */
export const combinedTemplate = (config: FieldSource): string | undefined => {
  const fields = setFields(config);
  if (!fields.length) {
    return undefined;
  }

  const blocks = fields
    .map(([field, text]) => `{% set spook_${field} %}${text}{% endset %}`)
    .join("");
  const mapping = fields
    .map(([field]) => `"${field}": spook_${field}`)
    .join(", ");

  // `to_json` and not the mapping itself: Home Assistant's own filter
  // writes text as it is, a ghost emoji included, and a mapping of text
  // in JSON is one Home Assistant parses back the same.
  return `${blocks}{{ {${mapping}} | to_json }}`;
};

/** The fields where a rendered `None` can only mean nothing. */
const NOTHING_FOR = new Set<TemplateField>(["icon", "picture"]);

/**
 * What came back from Home Assistant, as values. Undefined for anything
 * that is not a mapping, which only a template that broke out of its block
 * can make.
 */
export const parseResult = (result: unknown): TemplateValues | undefined => {
  let parsed = result;

  // Home Assistant parses the result, and has done so for years. Should it
  // ever hand back the text instead, it is still JSON.
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }

  const values: TemplateValues = {};
  for (const field of TEMPLATE_FIELDS) {
    const value = (parsed as Record<string, unknown>)[field];
    if (value === undefined || value === null) {
      continue;
    }

    const text = String(value).trim();

    // A block renders nothing as `None`, like a person without a picture.
    // No icon and no image has that name, so it is not there.
    if (NOTHING_FOR.has(field) && text === "None") {
      continue;
    }

    values[field] = text;
  }

  return values;
};

/** What a `visible` template renders when it means no. */
const HIDING = new Set(["", "false", "no", "off", "0", "none"]);

/**
 * Whether the badge shows, by its `visible` field. Not set: it shows.
 * Rendered to nothing, or to a no like `False`: it does not.
 */
export const isVisible = (values: TemplateValues): boolean =>
  values.visible === undefined || !HIDING.has(values.visible.toLowerCase());
