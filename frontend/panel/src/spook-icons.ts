/**
 * Icons of Spook's own set, `spook:`, for the panel.
 *
 * The panel names its icons the way Nuxt UI does, like `i-mdi-ghost`, and
 * carries only Material Design Icons. An icon of Spook's set goes in as a
 * component instead: Nuxt UI draws a component it is handed as an icon.
 * The path comes from the set the dashboard bundle carries, one name at a
 * time, so the panel takes along only what it uses.
 */
import { xray } from "../../dashboard/src/icons/spook/home-assistant.json";
import { defineComponent, h, markRaw, type Component } from "vue";

/**
 * An icon of the `spook:` set: one path, in the colour of the text. Raw: a
 * component is never made reactive, wherever it is handed around.
 */
const spookIcon = (name: string, path: string): Component =>
  markRaw(
    defineComponent({
      name: `SpookIcon${name}`,
      setup:
        (_, { attrs }) =>
        () =>
          h(
            "svg",
            {
              ...attrs,
              viewBox: "0 0 24 24",
              width: "1em",
              height: "1em",
              fill: "currentColor",
              "aria-hidden": "true",
              "data-spook-icon": name,
            },
            [h("path", { d: path })],
          ),
    }),
  );

/** `spook:xray`: X-ray's own icon, the light box with Spook in it. */
export const XRAY_ICON = spookIcon("xray", xray);
