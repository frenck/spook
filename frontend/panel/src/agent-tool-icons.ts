/**
 * The icons of the AI agents page: one for each group, one for each tool.
 *
 * The groups are the panel's: it knows them by name. A tool names its own
 * icon in Python, and Spook's answer carries it, like `mdi:backup-restore`
 * or `spook:xray`. The panel carries only the icons the build found in the
 * tools (`scripts/agent-tool-icons.ts`), so an icon it does not carry gets
 * the icon for any tool, never a hole.
 */
import { mdi, spook } from "virtual:spook-agent-tool-icons";
import { GHOST_ICON, XRAY_ICON, spookIcon, type Icon } from "./spook-icons";

/** The icon of a group this panel does not know: everything else. */
export const GROUP_ICON_FALLBACK = "i-mdi-dots-horizontal-circle-outline";

/** The icon of a tool without one the panel carries. */
export const TOOL_ICON_FALLBACK = "i-mdi-star-four-points-outline";

const GROUP_ICONS: Record<string, Icon> = {
  repairs_and_ideas: GHOST_ICON,
  home_at_a_glance: "i-mdi-home-search-outline",
  xray: XRAY_ICON,
  organizing: "i-mdi-folder-home-outline",
  automations: "i-mdi-robot",
  dashboards: "i-mdi-view-dashboard",
  energy: "i-mdi-lightning-bolt",
  apps_and_updates: "i-mdi-package-variant",
  people_and_access: "i-mdi-account-multiple",
  voice_and_ai: "i-mdi-microphone-message",
  troubleshooting: "i-mdi-stethoscope",
};

export const groupIcon = (key: string): Icon =>
  GROUP_ICONS[key] ?? GROUP_ICON_FALLBACK;

const CARRIED = new Set(mdi);

// A component for each `spook:` name, made once: the same one every time
// a row draws, so Vue never sees a new component for the same icon.
const SPOOK_ICONS = new Map(
  Object.entries(spook).map(([name, path]) => [name, spookIcon(name, path)]),
);

/** The icon to draw for a tool, as the panel names icons. */
export const toolIcon = (icon: string | null | undefined): Icon => {
  const [set, name] = (icon ?? "").split(":", 2);
  if (name === undefined) {
    return TOOL_ICON_FALLBACK;
  }

  if (set === "mdi" && CARRIED.has(name)) {
    return `i-mdi-${name}`;
  }

  return (set === "spook" && SPOOK_ICONS.get(name)) || TOOL_ICON_FALLBACK;
};
