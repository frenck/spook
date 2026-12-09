/**
 * The editor form of the action buttons feature.
 *
 * Loaded with `import()` when the editor opens: the bundle every page loads
 * has no room for what only the editor needs. It imports nothing the bundle
 * has, so the feature hands over what it needs from there.
 */
import type { LocalizeFunc } from "@spook/shared/hass";

/** One field of the editor form, as much of it as Spook reads. */
interface FormField {
  name: string;
}

/**
 * The form. `localizeFunc` is the one of the `hass` the feature was last
 * drawn with, if it was drawn yet.
 */
export const actionButtonsForm = (
  translationKey: (key: string) => string,
  localizeFunc: LocalizeFunc | undefined,
) => {
  const key = (name: string, part: "name" | "description") =>
    `action_buttons_feature.editor.${name}.${part}`;
  const text = (name: string, part: "name" | "description") =>
    localizeFunc?.(translationKey(key(name, part))) || undefined;
  const field = (name: string, selector: Record<string, unknown>) => ({
    selector,
    label: text(name, "name"),
    description: text(name, "description"),
  });

  return {
    schema: [
      {
        name: "buttons",
        selector: {
          object: {
            multiple: true,
            label_field: "label",
            description_field: "icon",
            fields: {
              label: field("label", { text: {} }),
              icon: field("icon", { icon: {} }),
              entity: field("entity", { entity: {} }),
              tap_action: field("tap_action", {
                ui_action: { default_action: "none" },
              }),
              confirmation: field("confirmation", { boolean: {} }),
            },
          },
        },
      },
    ],
    computeLabel: (schema: FormField, localizeFunc: LocalizeFunc) =>
      localizeFunc(translationKey(key(schema.name, "name"))),
    computeHelper: (schema: FormField, localizeFunc: LocalizeFunc) =>
      localizeFunc(translationKey(key(schema.name, "description"))),
  };
};
