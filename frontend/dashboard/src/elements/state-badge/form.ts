/**
 * The editor form of the state badge.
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
const CORE_FIELDS = new Set([
  "entity",
  "name",
  "icon",
  "color",
  "show_name",
  "show_state",
  "show_icon",
  "tap_action",
  "content",
  "interactions",
]);

/**
 * The form. `localizeFunc` has Spook's strings in it, if there was a `hass`
 * to load them with.
 */
export const stateBadgeForm = (
  translationKey: (key: string) => string,
  localizeFunc: LocalizeFunc | undefined,
) => {
  const key = (name: string, part: "name" | "description") =>
    `state_badge.editor.${name}.${part}`;
  const text = (name: string, part: "name" | "description") =>
    localizeFunc?.(translationKey(key(name, part))) || undefined;
  const field = (name: string, selector: Record<string, unknown>) => ({
    selector,
    label: text(name, "name"),
    description: text(name, "description"),
  });

  // Not Home Assistant's state picker: it needs an entity, and the dialog
  // of a rule is not told the badge's. So a list to pick from, the states
  // most rules are about, and any other typed in. On and off as Home
  // Assistant stores them, since that is what a rule compares; the other
  // two in Home Assistant's own words.
  const states = {
    select: {
      multiple: true,
      custom_value: true,
      options: [
        { value: "on", label: "on" },
        { value: "off", label: "off" },
        ...["unavailable", "unknown"].map((value) => ({
          value,
          label: localizeFunc?.(`state.default.${value}`) || value,
        })),
      ],
    },
  };

  return {
    schema: [
      { name: "entity", required: true, selector: { entity: {} } },
      {
        name: "rules",
        selector: {
          object: {
            multiple: true,
            fields: {
              state: field("state", states),
              state_not: field("state_not", states),
              above: field("above", { number: { mode: "box", step: "any" } }),
              below: field("below", { number: { mode: "box", step: "any" } }),
              icon: field("icon", { icon: {} }),
              color: field("color", {
                ui_color: { default_color: "state", include_state: true },
              }),
              text: field("text", { text: {} }),
            },
          },
        },
      },
      {
        name: "content",
        type: "expandable",
        flatten: true,
        schema: [
          {
            name: "name",
            selector: { entity_name: {} },
            context: { entity: "entity" },
          },
          {
            name: "",
            type: "grid",
            schema: [
              {
                name: "icon",
                selector: { icon: {} },
                context: { icon_entity: "entity" },
              },
              {
                name: "color",
                selector: {
                  ui_color: { default_color: "state", include_state: true },
                },
              },
              // The switches show the default when the option is not
              // set, the way the badge falls back to it below.
              ...(
                [
                  ["show_name", false],
                  ["show_state", true],
                  ["show_icon", true],
                ] as const
              ).map(([name, shown]) => ({
                name,
                default: shown,
                selector: { boolean: {} },
              })),
            ],
          },
        ],
      },
      {
        name: "interactions",
        type: "expandable",
        flatten: true,
        schema: [
          {
            name: "tap_action",
            selector: { ui_action: { default_action: "more-info" } },
            // So the action picker leaves out what this entity cannot do,
            // like toggling a sensor.
            context: { entity_id: "entity" },
          },
        ],
      },
    ],
    // The options the entity badge has too go by its words, translated
    // in every language Home Assistant speaks.
    computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
      CORE_FIELDS.has(schema.name)
        ? undefined
        : localizeFunc(translationKey(key(schema.name, "name"))),
    computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
      CORE_FIELDS.has(schema.name)
        ? undefined
        : localizeFunc(translationKey(key(schema.name, "description"))) ||
          undefined,
  };
};
