/**
 * The editor form of the count badge.
 *
 * Loaded with `import()` when the editor opens: the bundle every page loads
 * has no room for what only the editor needs. It imports nothing the bundle
 * has, so the badge hands over what it needs from there.
 */
import type { LocalizeFunc } from "@spook/shared/hass";

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/** The options the entity badge of Home Assistant has words for itself. */
const CORE_FIELDS = new Set(["entity", "name", "icon"]);

export const countBadgeForm = (translationKey: (key: string) => string) => {
  const key = (schema: FormField, part: "name" | "description") =>
    `count_badge.editor.${schema.name}.${part}`;

  return {
    schema: [
      {
        name: "entity",
        required: true,
        // The sensor alone: the binary sensor of the helper has no number.
        selector: {
          entity: {
            filter: { integration: "spook_count", domain: "sensor" },
          },
        },
      },
      {
        name: "name",
        selector: { entity_name: {} },
        context: { entity: "entity" },
      },
      {
        name: "icon",
        selector: { icon: {} },
        context: { icon_entity: "entity" },
      },
      { name: "show_zero", default: false, selector: { boolean: {} } },
    ],
    // The options the entity badge has too go by its words, translated
    // in every language Home Assistant speaks.
    computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
      CORE_FIELDS.has(schema.name)
        ? undefined
        : localizeFunc(translationKey(key(schema, "name"))),
    computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
      CORE_FIELDS.has(schema.name)
        ? undefined
        : localizeFunc(translationKey(key(schema, "description"))) || undefined,
  };
};
