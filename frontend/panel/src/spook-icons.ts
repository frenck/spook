/**
 * Icons of Spook's own set, `spook:`, for the panel.
 *
 * The panel names its icons the way Nuxt UI does, like `i-mdi-ghost`, and
 * carries only Material Design Icons. An icon of Spook's set goes in as a
 * component instead: Nuxt UI draws a component it is handed as an icon.
 * The path comes from `virtual:spook-icon/<name>`, one name at a time, so
 * the panel takes along only what it uses.
 */
import accessPointCeiling from "virtual:spook-icon/access-point-ceiling";
import automationAction from "virtual:spook-icon/automation-action";
import automationCondition from "virtual:spook-icon/automation-condition";
import automationTrigger from "virtual:spook-icon/automation-trigger";
import devicesAlert from "virtual:spook-icon/devices-alert";
import energyMonitor from "virtual:spook-icon/energy-monitor";
import forumStarFourPoints from "virtual:spook-icon/forum-star-four-points";
import ghost from "virtual:spook-icon/ghost";
import homeSolarPanel from "virtual:spook-icon/home-solar-panel";
import icons from "virtual:spook-icon/icons";
import meshBridge from "virtual:spook-icon/mesh-bridge";
import meshNetwork from "virtual:spook-icon/mesh-network";
import networkSwitch from "virtual:spook-icon/network-switch";
import powerSleepOff from "virtual:spook-icon/power-sleep-off";
import radioGateway from "virtual:spook-icon/radio-gateway";
import smartPlug from "virtual:spook-icon/smart-plug";
import smartPlugAlert from "virtual:spook-icon/smart-plug-alert";
import thread from "virtual:spook-icon/thread";
import threadBorderRouter from "virtual:spook-icon/thread-border-router";
import uses from "virtual:spook-icon/uses";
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

/** `spook:ghost`: the ghost of Spook's logo, Spook's panel in the sidebar. */
export const GHOST_ICON = spookIcon("ghost", ghost);

/** `spook:xray`: X-ray's own icon, the light box with Spook in it. */
export const XRAY_ICON = spookIcon("xray", xray);

/** `spook:icons`: the Icons tab, every icon Home Assistant can draw. */
export const ICONS_ICON = spookIcon("icons", icons);

/** `spook:forum-star-four-points`: the AI agents page, what agents may do. */
export const AGENTS_ICON = spookIcon(
  "forum-star-four-points",
  forumStarFourPoints,
);

/** `spook:thread`: the Thread network, in X-ray's Connections lens. */
export const THREAD_ICON = spookIcon("thread", thread);

/**
 * `spook:thread-border-router`: where Thread reaches Home Assistant, in
 * X-ray's Connections lens.
 */
export const THREAD_BORDER_ROUTER_ICON = spookIcon(
  "thread-border-router",
  threadBorderRouter,
);
/** `spook:mesh-network`: the Connections lens of X-ray. */
export const MESH_NETWORK_ICON = spookIcon("mesh-network", meshNetwork);

/** `spook:mesh-bridge`: a hub that keeps its own network, in X-ray. */
export const MESH_BRIDGE_ICON = spookIcon("mesh-bridge", meshBridge);

/**
 * `spook:radio-gateway`: io-homecontrol, where every device talks to its
 * box, in X-ray's Connections lens.
 */
export const RADIO_GATEWAY_ICON = spookIcon("radio-gateway", radioGateway);

/** `spook:access-point-ceiling`: where a Wi-Fi hop ends, on a way in X-ray. */
export const ACCESS_POINT_ICON = spookIcon(
  "access-point-ceiling",
  accessPointCeiling,
);

/** `spook:network-switch`: a node between two cables, on a way in X-ray. */
export const NETWORK_SWITCH_ICON = spookIcon("network-switch", networkSwitch);

/** `spook:devices-alert`: the Problems lens of X-ray. */
export const DEVICES_ALERT_ICON = spookIcon("devices-alert", devicesAlert);

/** `spook:uses`: the What uses it lens of X-ray. */
export const USES_ICON = spookIcon("uses", uses);

/** `spook:automation-trigger`: what a device starts, on its What uses it page. */
export const AUTOMATION_TRIGGER_ICON = spookIcon(
  "automation-trigger",
  automationTrigger,
);

/** `spook:automation-condition`: what checks a device. */
export const AUTOMATION_CONDITION_ICON = spookIcon(
  "automation-condition",
  automationCondition,
);

/** `spook:automation-action`: what acts on a device. */
export const AUTOMATION_ACTION_ICON = spookIcon(
  "automation-action",
  automationAction,
);

/** `spook:energy-monitor`: the Energy lens of X-ray. */
export const ENERGY_MONITOR_ICON = spookIcon("energy-monitor", energyMonitor);

/** `spook:home-solar-panel`: the sun, where the home's power comes from. */
export const HOME_SOLAR_PANEL_ICON = spookIcon(
  "home-solar-panel",
  homeSolarPanel,
);

/** `spook:smart-plug`: power sensors not on the energy dashboard. */
export const SMART_PLUG_ICON = spookIcon("smart-plug", smartPlug);

/** `spook:power-sleep-off`: what never sleeps, Always on in the Energy lens. */
export const POWER_SLEEP_OFF_ICON = spookIcon("power-sleep-off", powerSleepOff);

/** `spook:smart-plug-alert`: a meter that cannot tell what is always on yet. */
export const SMART_PLUG_ALERT_ICON = spookIcon(
  "smart-plug-alert",
  smartPlugAlert,
);
