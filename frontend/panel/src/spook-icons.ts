/**
 * Icons of Spook's own set, `spook:`, for the panel.
 *
 * The panel names its icons the way Nuxt UI does, like `i-mdi-ghost`, and
 * carries only Material Design Icons. An icon of Spook's set goes in as a
 * component instead: Nuxt UI draws a component it is handed as an icon.
 * The path comes from `virtual:spook-icon/<name>`, one name at a time, so
 * the panel takes along only what it uses.
 */
import devicesAlert from "virtual:spook-icon/devices-alert";
import meshBridge from "virtual:spook-icon/mesh-bridge";
import meshNetwork from "virtual:spook-icon/mesh-network";
import thread from "virtual:spook-icon/thread";
import xray from "virtual:spook-icon/xray";
import { defineComponent, h, markRaw, type Component } from "vue";

/** An icon as Nuxt UI takes it: a name like `i-mdi-ghost`, or a component. */
export type Icon = string | Component;

/**
 * An icon of the `spook:` set: one path, in the colour of the text. Raw: a
 * component is never made reactive, wherever it is handed around.
 */
export const spookIcon = (name: string, path: string): Component =>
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

/** `spook:thread`: the Thread network, in X-ray's Connections lens. */
export const THREAD_ICON = spookIcon("thread", thread);

/** `spook:mesh-network`: the Connections lens of X-ray. */
export const MESH_NETWORK_ICON = spookIcon("mesh-network", meshNetwork);

/** `spook:mesh-bridge`: a hub that keeps its own network, in X-ray. */
export const MESH_BRIDGE_ICON = spookIcon("mesh-bridge", meshBridge);

/** `spook:devices-alert`: the Problems lens of X-ray. */
export const DEVICES_ALERT_ICON = spookIcon("devices-alert", devicesAlert);
