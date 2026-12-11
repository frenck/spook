/**
 * The sidebar page: which of Home Assistant's sidebar items it lets you
 * edit, what they are called, and the pages a shortcut can go to without
 * anybody typing a path.
 */
import type { HassPanel, HomeAssistant } from "@spook/shared/hass";
import { SIDEBAR_SHORTCUT_COMPONENT } from "@spook/shared/websocket/sidebar-shortcuts-list";

/**
 * Panels the sidebar draws by itself, whatever they say: Settings, the
 * profile, and the page for an address that leads nowhere. A name or an
 * icon for them would change nothing (`FIXED_PANELS`, `src/data/panel.ts`
 * in the frontend).
 */
const FIXED_PANELS = new Set(["config", "profile", "notfound"]);

/**
 * Panels the frontend uses on the inside, never for the sidebar: the one
 * that shows an app's own page. Without a title it is in nobody's sidebar,
 * and a name would put it there, as a link to nothing (`SYSTEM_PANELS`,
 * `src/data/panel.ts` in the frontend). The other internal ones start with
 * an underscore.
 */
const INTERNAL_PANELS = new Set(["app"]);

/**
 * The panel Home Assistant hands out as the Marketplace. The frontend
 * names it itself, not by a translation (`getPanelTitle`).
 */
const MARKETPLACE_PANEL = "marketplace";
const MARKETPLACE_NAME = "Marketplace";

/** One item of the sidebar, the way the page shows it. */
export interface SidebarItem {
  /** Its URL path, which `frontend/update_panel` knows it by. */
  urlPath: string;
  /** What the sidebar calls it, in the language of who is looking. */
  name: string;
  /** Like `mdi:chart-box`, or undefined when it has none. */
  icon: string | undefined;
  /** False when nobody gets it in their sidebar. */
  shown: boolean;
  requireAdmin: boolean;
  /**
   * True when the sidebar calls it the same whatever its title: the
   * Marketplace. Another name would not show.
   */
  fixedName: boolean;
}

/**
 * What the sidebar calls a panel, the way the frontend works it out: its
 * title is a key it translates, like `history`, or a name somebody gave it.
 * One without a title goes by its path, so it is still somewhere on the
 * page.
 */
export const nameOf = (hass: HomeAssistant, panel: HassPanel): string => {
  if (panel.url_path === MARKETPLACE_PANEL) {
    return MARKETPLACE_NAME;
  }
  if (!panel.title) {
    return panel.url_path;
  }
  return hass.localize(`panel.${panel.title}`) || panel.title;
};

/** A panel that only sends an old link on: X-ray's address without its item. */
const forwardsOnly = (panel: HassPanel): boolean =>
  typeof panel.config === "object" &&
  panel.config !== null &&
  "forward" in panel.config;

/**
 * Whether the page lets you edit this panel.
 *
 * Not the ones the sidebar draws by itself. Not the internal ones, like the
 * redirect behind My Home Assistant links, whose path starts with an
 * underscore: a name would put them in the sidebar, as a link to nothing.
 * And not Spook's own shortcuts: those have their own form, and a change
 * here would hide what that form says. And not X-ray's address while it has
 * no item: it only sends an old link on to Spook's panel. Shown here, it
 * would put X-ray in the sidebar while Spook's own switch for it says off.
 *
 * The backend picks the same for Spook's tools for assistants
 * (`custom_components/spook/frontend/sidebar_items.py`). Keep the two in step.
 */
export const isEditable = (panel: HassPanel): boolean =>
  !FIXED_PANELS.has(panel.url_path) &&
  !INTERNAL_PANELS.has(panel.url_path) &&
  !panel.url_path.startsWith("_") &&
  panel.component_name !== SIDEBAR_SHORTCUT_COMPONENT &&
  !forwardsOnly(panel);

/** Every sidebar item the page lets you edit, sorted by name. */
export const sidebarItems = (hass: HomeAssistant): SidebarItem[] =>
  Object.values(hass.panels ?? {})
    .filter(isEditable)
    .map((panel) => ({
      urlPath: panel.url_path,
      name: nameOf(hass, panel),
      icon: panel.icon ?? undefined,
      shown: panel.show_in_sidebar,
      requireAdmin: panel.require_admin,
      fixedName: panel.url_path === MARKETPLACE_PANEL,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, hass.language));

/** A page a shortcut can go to, ready-made. */
export interface ShortcutTarget {
  /** Its key under `sidebar_page.targets`, for its name. */
  key: string;
  /** Without the leading slash, the way a shortcut keeps it. */
  path: string;
  /** The icon the shortcut starts with. */
  icon: string;
  /** A panel this page needs, like the apps of a Supervisor install. */
  needs?: string;
}

/**
 * Pages people ask for in their sidebar, at the paths of the frontend of
 * 2026.11 and later (`src/panels/config/ha-panel-config.ts`). Each one the
 * page itself lands on, so the shortcut lights up in the sidebar on a
 * Home Assistant that highlights shortcuts.
 */
export const SHORTCUT_TARGETS: readonly ShortcutTarget[] = [
  { key: "tools", path: "config/tools", icon: "mdi:hammer" },
  { key: "templates", path: "config/tools/template", icon: "mdi:code-braces" },
  { key: "states", path: "config/tools/state", icon: "mdi:list-status" },
  { key: "actions", path: "config/tools/action", icon: "mdi:play-box-outline" },
  { key: "logs", path: "config/logs", icon: "mdi:math-log" },
  {
    key: "automations",
    path: "config/automation/dashboard",
    icon: "mdi:robot",
  },
  { key: "scripts", path: "config/script/dashboard", icon: "mdi:script-text" },
  { key: "scenes", path: "config/scene/dashboard", icon: "mdi:palette" },
  { key: "helpers", path: "config/helpers", icon: "mdi:tools" },
  { key: "devices", path: "config/devices/dashboard", icon: "mdi:devices" },
  { key: "entities", path: "config/entities", icon: "mdi:shape" },
  {
    key: "integrations",
    path: "config/integrations/dashboard",
    icon: "mdi:puzzle",
  },
  { key: "apps", path: "config/apps", icon: "mdi:apps", needs: "app" },
];

/** The ready-made pages this Home Assistant has. */
export const shortcutTargets = (hass: HomeAssistant): ShortcutTarget[] =>
  SHORTCUT_TARGETS.filter(
    (target) => target.needs === undefined || target.needs in hass.panels,
  );

/**
 * The path the way a shortcut keeps it, the way the backend makes it:
 * `/config/tools/` from the address bar is `config/tools`.
 */
export const normalizePath = (path: string): string =>
  path.trim().replace(/^\//, "").replace(/\/$/, "");

/**
 * Whether this looks like an icon: a set and a name, like `mdi:hammer`.
 * The backend checks it the same way.
 */
export const isIcon = (icon: string): boolean => /^[^:\s]+:[^:\s]+$/.test(icon);
