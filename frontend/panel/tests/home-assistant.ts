/**
 * A Home Assistant for the panel's tests: a few issues, Spook's version,
 * and every websocket command the panel sends written down.
 */
import { useToast } from "@nuxt/ui/composables/useToast";
// Loaded now, not when the first toast shows. Nuxt UI's toaster imports
// its toast lazily, and on a busy machine that took longer than a test
// waited for one. The panel's bundle is one file: there it is never late.
import "@nuxt/ui/components/Toast.vue";
import ui from "@nuxt/ui/vue-plugin";
import type { HomeAssistant } from "@spook/shared/hass";
import {
  ISSUE_REGISTRY_UPDATED,
  type RepairsIssue,
} from "@spook/shared/repairs";
import type {
  SpookExclusionList,
  SpookExclusionsAnswer,
} from "@spook/shared/websocket/exclusions-list";
import type {
  HappinessCheck,
  HappinessCounts,
  HappinessLens,
  SpookHappiness,
  SpookHappinessEvent,
} from "@spook/shared/websocket/happiness-subscribe";
import type { HappinessMove } from "@spook/shared/websocket/happiness-list-moves";
import type { HappinessFoundAnswer } from "@spook/shared/websocket/happiness-list-found";
import type { HappinessThing } from "@spook/shared/websocket/happiness-list-things";
import type { Inventory } from "@spook/shared/websocket/inventory-list";
import type { XrayUsageCounts } from "@spook/shared/websocket/xray-usage-counts";
import type { XrayImpact } from "@spook/shared/websocket/xray-impact";
import type { SpookHandoffAnswer } from "@spook/shared/websocket/editor-handoff";
import type { SpookSavedDocument } from "@spook/shared/websocket/editor-saved-documents";
import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import type { IconUsages } from "@spook/shared/websocket/icons-usages";
import type { LocalIconsInspected } from "@spook/shared/websocket/local-icons-inspect";
import type { LocalIconCleaned } from "@spook/shared/websocket/local-icons-clean";
import type { ComposeAnswer } from "@spook/shared/websocket/local-icons-compose";
import type { IconifySet } from "@spook/shared/websocket/iconify-sets";
import type { IconifyResults } from "@spook/shared/websocket/iconify-search";
import type { IconifyIcon } from "@spook/shared/websocket/iconify-icon";
import type { SpookRule } from "@spook/shared/websocket/rules-list";
import type {
  AgentTool,
  AgentTools,
} from "@spook/shared/websocket/agent-tools-list";
import {
  AGENT_INSTRUCTIONS_LONGEST,
  type AgentToolsChanges,
} from "@spook/shared/websocket/agent-tools-update";
import type { SpookRulesEvent } from "@spook/shared/websocket/rules-subscribe";
import type { SpookPlaces } from "@spook/shared/websocket/places-list";
import { flushPromises, mount } from "@vue/test-utils";
import { onTestFinished, vi } from "vitest";
import { ref, shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { routes } from "../src/routes";
import { fakeHass } from "../../shared/tests/fake-hass";
import App from "../src/App.vue";
import { DOOR, HASS, NARROW, type Door } from "../src/hass";
import type { SpookSettings } from "@spook/shared/websocket/settings-subscribe";
import type { SpookSidebarShortcut } from "@spook/shared/websocket/sidebar-shortcuts-list";
import type { SpookSessions } from "@spook/shared/websocket/sessions-list";
import type { SpookStarAsk } from "@spook/shared/websocket/star-ask-get";
import type { XrayAlwaysOn } from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { PowerHours } from "@spook/shared/websocket/recorder-statistics";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { XrayProblems } from "@spook/shared/websocket/xray-problems";
import type { XrayEvent } from "@spook/shared/websocket/xray-subscribe";
import type { XrayZigbee2MqttNetwork } from "@spook/shared/websocket/xray-zigbee2mqtt-routes";
import { recordedAnswer } from "./connections-cases";
import {
  BROWSER_TAB_ICON_UPLOAD,
  BROWSER_TAB_TITLE_LONGEST,
} from "@spook/shared/websocket/settings-update";

// What Python's `strip()` takes off both ends, which is a little more than
// what `trim()` does, like the separators below a space and U+0085. Those
// are control characters: that is the point.
const PYTHON_SPACES =
  // eslint-disable-next-line no-control-regex
  /^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

// What Python's `isprintable()` refuses: every control, format and
// separator character but the plain space. Like U+FEFF.
const PYTHON_NOT_PRINTABLE = /(?! )[\p{C}\p{Z}]/u;

export const issue = (overrides: Partial<RepairsIssue> = {}): RepairsIssue => ({
  domain: "spook",
  issue_id: "automation_unknown_entity_references_automation.lights",
  issue_domain: "automation",
  severity: "warning",
  created: "2026-11-25T08:00:00+00:00",
  ignored: false,
  dismissed_version: null,
  is_fixable: false,
  learn_more_url: "https://spook.boo/automation#unknown-entity-references",
  translation_key: "automation_unknown_entity_references",
  translation_placeholders: { automation: "Lights" },
  ...overrides,
});

export const rule = (overrides: Partial<SpookRule> = {}): SpookRule => ({
  rule_id: "automation_unknown_entity_references",
  domain: "automation",
  enabled: true,
  open_issues: 0,
  ignored_issues: 0,
  documentation_url: "https://spook.boo/automation#unknown-entity-references",
  excludable: true,
  excluded_by: ["entity", "device", "area", "floor"],
  state: "set_up",
  looking: false,
  last_look: null,
  ...overrides,
});

/** A check of Spook's happiness: one that passes, unless told otherwise. */
export const check = (
  overrides: Partial<HappinessCheck> = {},
): HappinessCheck => ({
  lens: "reliable",
  part: null,
  weight: 3,
  noticed: false,
  spook_rule: false,
  cap: null,
  state: "passed",
  credit: 1,
  findings_ignored: 0,
  gain: null,
  ...overrides,
});

const HAPPINESS_LENSES: HappinessLens[] = [
  "configuration",
  "reliable",
  "up_to_date",
  "recoverable",
  "secure",
  "system",
];

const countsOf = (checks: HappinessCheck[]): HappinessCounts => {
  const scored = checks.filter((item) => !item.noticed);
  const inState = (state: HappinessCheck["state"]) =>
    scored.filter((item) => item.state === state).length;
  return {
    checks_passed: inState("passed"),
    checks_failed: inState("failed"),
    checks_off: inState("off"),
    checks_ignored: inState("ignored"),
    checks_could_not_look: inState("could_not_look"),
    checks_nothing_to_look_at: inState("nothing_to_look_at"),
    findings_ignored: scored.reduce(
      (sum, item) => sum + item.findings_ignored,
      0,
    ),
  };
};

/**
 * Spook's happiness with these checks. The counts and the failing ones are
 * worked out from them, the way the model does. Scores are not: they are
 * the model's arithmetic, so a test gives the ones it shows.
 */
export const happiness = (
  checks: Record<string, HappinessCheck>,
  overrides: Partial<SpookHappiness> & {
    scores?: Partial<Record<HappinessLens, number | null>>;
  } = {},
): SpookHappiness => {
  const { scores = {}, ...rest } = overrides;
  const entries = Object.entries(checks);
  const failing = (lens: HappinessLens | undefined, noticed: boolean) =>
    entries
      .filter(
        ([, item]) =>
          (lens === undefined || item.lens === lens) &&
          item.noticed === noticed &&
          item.state === "failed",
      )
      .map(([key]) => key)
      .sort();

  return {
    model_version: 1,
    number: 100,
    total: 100,
    mood: "over_the_moon",
    cap: null,
    counts: countsOf(Object.values(checks)),
    noticed: failing(undefined, true),
    lenses: Object.fromEntries(
      HAPPINESS_LENSES.map((lens) => [
        lens,
        {
          score: lens in scores ? scores[lens]! : 100,
          counts: countsOf(
            Object.values(checks).filter((item) => item.lens === lens),
          ),
          failing: failing(lens, false),
          noticed: failing(lens, true),
          parts:
            lens === "configuration"
              ? { automations: 100, dashboards: 100, helpers: 100 }
              : {},
        },
      ]),
    ) as SpookHappiness["lenses"],
    checks,
    ...rest,
  };
};

/** Spook's own list with nothing on it, or with what is given. */
export const listed = (
  overrides: Partial<SpookExclusionList> = {},
): SpookExclusionList => ({
  entities: [],
  devices: [],
  areas: [],
  floors: [],
  dashboards: [],
  config_entries: [],
  blueprints: [],
  assist_pipelines: [],
  labels: [],
  notify_services: [],
  dashboard_resources: [],
  www_folders: [],
  ...overrides,
});

/** Where each kind is on the list, the way the backend keeps it. */
const LIST_KEYS: Record<string, keyof SpookExclusionList> = {
  entity: "entities",
  device: "devices",
  area: "areas",
  floor: "floors",
  dashboard: "dashboards",
  config_entry: "config_entries",
  blueprint: "blueprints",
  assist_pipeline: "assist_pipelines",
  label: "labels",
  notify_service: "notify_services",
  dashboard_resource: "dashboard_resources",
  www_folder: "www_folders",
};

/** One thing an AI agent can do: on, and handed out, unless told otherwise. */
export const agentTool = (overrides: Partial<AgentTool> = {}): AgentTool => ({
  name: "spook__list_ghosts",
  group: "repairs_and_ideas",
  icon: "spook:ghost",
  kind: "looks",
  on: true,
  handed_out: true,
  ...overrides,
});

/** What AI agents can do in a small home: three groups, every kind. */
export const AGENT_TOOLS: AgentTool[] = [
  agentTool({ name: "spook__list_ghosts" }),
  agentTool({
    name: "spook__ignore_ghost",
    icon: "spook:asleep",
    kind: "changes",
  }),
  agentTool({ name: "spook__fix_ghost", icon: "spook:happy", kind: "removes" }),
  agentTool({
    name: "spook__xray_overview",
    group: "xray",
    icon: "spook:xray",
  }),
  agentTool({
    name: "spook__energy_report",
    group: "energy",
    icon: "mdi:chart-bar",
  }),
  agentTool({
    name: "spook__add_to_energy",
    group: "energy",
    icon: "spook:card-energy-distribution",
    kind: "changes",
  }),
  agentTool({
    name: "spook__remove_energy_device",
    group: "energy",
    icon: "spook:smart-plug",
    kind: "removes",
  }),
];

/** What the backend says each tool is: handed out by its switches. */
const handOut = (agentTools: AgentTools): AgentTools => ({
  ...agentTools,
  tools: agentTools.tools.map((tool) => ({
    ...tool,
    handed_out:
      tool.on &&
      !agentTools.groups_off.includes(tool.group) &&
      !(agentTools.look_only && tool.kind !== "looks"),
  })),
});

export const homeAssistant = (
  issues: RepairsIssue[] = [],
  rules: SpookRule[] = [],
) => {
  const state = {
    issues: [...issues],
    rules: rules.map((item) => ({ ...item })),
    /** Set to make `spook/rules/update` fail with this error. */
    refuseUpdate: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/rules/inspect` fail with this error. */
    refuseInspect: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/rules/subscribe` fail with this error. */
    refuseSubscribe: undefined as { code: string; message: string } | undefined,
    /** What the first event of `spook/happiness/subscribe` holds. */
    happiness: null as SpookHappiness | null,
    /** Set to make `spook/happiness/subscribe` fail with this error. */
    refuseHappiness: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/happiness/update` fail with this error. */
    refuseSwitch: undefined as { code: string; message: string } | undefined,
    /** What `spook/happiness/list_moves` answers, the oldest first. */
    moves: [] as HappinessMove[],
    /** Set to make `spook/happiness/list_moves` fail with this error. */
    refuseMoves: undefined as { code: string; message: string } | undefined,
    /** What `spook/happiness/list_things` answers. */
    things: [] as HappinessThing[],
    /** What `spook/happiness/list_found` answers, by the key of the check. */
    found: {} as HappinessFoundAnswer["found"],
    /** Set to make `spook/happiness/list_found` fail with this error. */
    refuseFound: undefined as { code: string; message: string } | undefined,
    /** The issue IDs `repairs/ignore_issue` refuses to change. */
    refuseIgnoreOf: [] as string[],
    /** Set to make `spook/happiness/list_things` fail with this error. */
    refuseThings: undefined as { code: string; message: string } | undefined,
    /** What `spook/inventory/list` answers. */
    inventory: { devices: [], entities: [] } as Inventory,
    /** Set to make `spook/inventory/list` fail with this error. */
    refuseInventory: undefined as { code: string; message: string } | undefined,
    /** What `spook/exclusions/list` answers. */
    exclusions: {
      label_id: "excluded_from_spook",
      entities: [],
      devices: [],
      areas: [],
      excluded: listed(),
    } as SpookExclusionsAnswer,
    /** Set to make `spook/exclusions/list` fail with this error. */
    refuseExclusions: undefined as
      { code: string; message: string } | undefined,
    /** Set to make `spook/exclusions/add` and `remove` fail with this. */
    refuseChange: undefined as { code: string; message: string } | undefined,
    /** The label registry. */
    labels: [{ label_id: "excluded_from_spook", name: "Excluded from Spook" }],
    /** The floor registry. */
    floors: [] as { floor_id: string; name: string }[],
    /** Set to make `lovelace/dashboards/list` fail. */
    refuseDashboards: false,
    /** The dashboards besides the default one. */
    dashboards: [] as { url_path: string; title: string }[],
    /** The config entries. */
    configEntries: [] as { entry_id: string; domain: string; title: string }[],
    /** What `spook/issues/owners` answers, by issue ID. */
    owners: {} as Record<string, SpookIssueOwner>,
    /** Set to make `spook/issues/owners` fail with this error. */
    refuseOwners: undefined as { code: string; message: string } | undefined,
    /** What `spook/editor/saved_documents` can answer, by what it is asked. */
    savedDocuments: {} as Record<string, SpookSavedDocument>,
    /** Set to make `spook/editor/saved_documents` fail with this error. */
    refuseSavedDocuments: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/editor/handoff` answers. */
    handoff: { ticket: "0123456789abcdef".repeat(3) } as SpookHandoffAnswer,
    /** Set to make `spook/editor/handoff` fail with this error. */
    refuseHandoff: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/editor/web_send` fail with this error. */
    refuseWebSend: undefined as { code: string; message: string } | undefined,
    /** Spook's own settings, as `spook/settings/subscribe` sends them. */
    settings: {
      low_battery_level: 20,
      unused_custom_integrations_grace_days: 7,
      tidiness_grace_days: 1,
      happiness_counts_after_hours: 24,
      failed_integrations_after_minutes: 15,
      backup_late_days: 1,
      discovery: true,
      panel_in_sidebar: true,
      xray_in_sidebar: true,
      browser_tab_title: null,
      browser_tab_icon: null,
      vscode_access: "home_network",
    } as SpookSettings,
    /** Set to make `spook/settings/subscribe` fail with this error. */
    refuseSettings: undefined as { code: string; message: string } | undefined,
    /**
     * What Home Assistant's store of the user keeps under `spook`, as
     * `frontend/subscribe_user_data` sends it. Nothing yet by default.
     */
    userData: null as Record<string, unknown> | null,
    /** Set to make `frontend/set_user_data` fail with this error. */
    refuseUserData: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/settings/update` fail with this error. */
    refuseSettingsUpdate: undefined as
      { code: string | number; message: string } | undefined,
    /** Spook's sidebar shortcuts, as `spook/sidebar_shortcuts/list` has them. */
    shortcuts: [] as SpookSidebarShortcut[],
    /** Set to make `spook/sidebar_shortcuts/list` fail with this error. */
    refuseShortcuts: undefined as { code: string; message: string } | undefined,
    /** Set to make a change to the shortcuts fail with this error. */
    refuseShortcutChange: undefined as
      { code: string; message: string } | undefined,
    /** Set to make `frontend/update_panel` fail with this error. */
    refuseUpdatePanel: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/sessions/list` answers. */
    sessions: { users: [] } as SpookSessions,
    /** Set to make `spook/sessions/list` fail with this error. */
    refuseSessions: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/sessions/remove` fail with this error. */
    refuseSessionRemove: undefined as
      { code: string; message: string } | undefined,
    /**
     * What `spook/star_ask/get` answers. By default a user who just opened
     * the panel for the first time: no ask.
     */
    starAsk: {
      first_seen: new Date().toISOString(),
      answered: false,
      installed: "2026-01-01T00:00:00+00:00",
    } as SpookStarAsk,
    /** Set to make `spook/star_ask/answer` fail with this error. */
    refuseStarAnswer: undefined as
      { code: string; message: string } | undefined,
    /**
     * The floors and areas, as `spook/places/list` answers them: none yet.
     * Marked the way the backend marks them, see `markPlace`.
     */
    places: { floors: [], areas: [] } as SpookPlaces,
    /** Set to make `spook/places/list` fail with this error. */
    refusePlaces: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/places/update` fail with this error. */
    refusePlaceUpdate: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/xray/overview` answers: a home without anything yet. */
    xray: xrayOverview(),
    /**
     * The links of the home: with the overview, what `spook/xray/connections`
     * answers for, from the backend's cases (`connections-cases.ts`).
     */
    xrayLinks: { links: [], signals: [], sources: [] } as XrayLinks,
    /** Set to make `spook/xray/connections` fail with this error. */
    refuseXrayConnections: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/xray/energy` answers: no energy settings, nothing measures. */
    xrayEnergy: {
      set_up: false,
      sources: [],
      meters: [],
      sensors: [],
      devices: {},
    } as XrayEnergy,
    /** Set to make `spook/xray/energy` fail with this error. */
    refuseXrayEnergy: undefined as
      { code: string; message: string } | undefined,
    /** What `recorder/statistics_during_period` answers: no statistics. */
    powerHours: {} as PowerHours,
    /** Set to make `recorder/statistics_during_period` fail with this. */
    refusePowerHours: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/xray/usage_counts` answers: nothing uses anything. */
    xrayUsageCounts: {
      things: {},
      areas: {},
      floors: {},
      behind: {},
      places: 0,
      kinds: {},
      not_read: {
        dashboards_not_loaded: [],
        dashboards_drawn_by_home_assistant: [],
        disabled: { automation: 0, script: 0 },
        unsure: [],
        devices_read_in: ["automation", "script"],
        yaml_template_entities_read_for: ["area", "floor", "label"],
      },
    } as XrayUsageCounts,
    /** Set to make `spook/xray/usage_counts` fail with this error. */
    refuseXrayUsageCounts: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/xray/impact` answers, for any device: nothing uses it. */
    xrayImpact: {
      thing: { device_id: null, entity_id: null },
      devices: [],
      uses: {
        automation: [],
        script: [],
        scene: [],
        group: [],
        helper: [],
        template: [],
        dashboard: [],
      },
      behind: {
        devices: [],
        another_network: [],
        uses: {
          automation: [],
          script: [],
          scene: [],
          group: [],
          helper: [],
          template: [],
          dashboard: [],
        },
        reached: {
          automation: [],
          script: [],
          scene: [],
          group: [],
          helper: [],
          template: [],
          dashboard: [],
        },
      },
      not_read: {
        dashboards_not_loaded: [],
        dashboards_drawn_by_home_assistant: [],
        disabled: { automation: 0, script: 0 },
        unsure: [],
        devices_read_in: ["automation", "script"],
        yaml_template_entities_read_for: ["area", "floor", "label"],
      },
    } as XrayImpact,
    /** Set to make `spook/xray/impact` fail with this error. */
    refuseXrayImpact: undefined as
      { code: string; message: string } | undefined,
    /**
     * What `spook/xray/problems` answers, for any scope: nothing wants a
     * look. A test of one room sets the answer of that room.
     */
    xrayProblems: problemsAnswer(),
    /** Set to make `spook/xray/problems` fail with this error. */
    refuseXrayProblems: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/xray/energy_today` answers: nothing compiled yet. */
    xrayEnergyToday: {
      set_up: false,
      statistics: true,
      since: "2026-12-05T00:00:00+01:00",
      until: null,
      home: null,
      home_missing: [],
      placed: null,
      placed_at_least: false,
      not_placed: null,
      over: false,
      meters: {},
      areas: [],
      devices: {},
      sensors: {},
      always_on_kwh: null,
    } as XrayEnergyToday,
    /** What `spook/xray/always_on` answers: no energy settings. */
    xrayAlwaysOn: {
      set_up: false,
      statistics: true,
      days: [],
      home: {
        watts: null,
        kwh_a_day: null,
        lows: [],
        reason: "no_settings",
        from: null,
      },
      home_missing: [],
      placed: null,
      not_placed: null,
      part_missing: false,
      without_number: [],
      rooms: [],
      devices: [],
    } as XrayAlwaysOn,
    /** Set to make `spook/xray/always_on` fail with this error. */
    refuseXrayAlwaysOn: undefined as
      { code: string; message: string } | undefined,
    /** Set to make `spook/xray/always_on_meant` fail with this error. */
    refuseXrayAlwaysOnMeant: undefined as
      { code: string; message: string } | undefined,
    /** Set to hold `spook/xray/always_on_meant` until this settles. */
    holdXrayAlwaysOnMeant: undefined as Promise<void> | undefined,
    /**
     * Devices Spook keeps meant to be on whatever it is told, like one on
     * the Kept out list or with Spook's label.
     */
    keptMeantOn: [] as string[],
    /** What `spook/xray/zigbee2mqtt_routes` answers: no Zigbee2MQTT. */
    zigbee2mqttRoutes: [] as XrayZigbee2MqttNetwork[],
    /** Set to make `spook/xray/zigbee2mqtt_routes` fail with this. */
    failZigbee2MqttRoutes: undefined as unknown,
    /** Every bridge `spook/xray/zigbee2mqtt_routes_ask` was sent for. */
    zigbee2mqttAsked: [] as string[],
    /** Set to make `spook/xray/zigbee2mqtt_routes_ask` refuse with this. */
    refuseZigbee2MqttAsk: undefined as
      { code: string; message: string } | undefined,
    /** Set to hold `spook/xray/zigbee2mqtt_routes_ask` until this settles. */
    holdZigbee2MqttAsk: undefined as Promise<void> | undefined,
    /** Set to make `spook/xray/overview` fail with this error. */
    refuseXray: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/xray/subscribe` fail with this error. */
    refuseXraySubscribe: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/local_icons/inspect` answers: no folder. */
    localIcons: {
      folder: "spook/icons",
      folder_exists: false,
      icons: [],
      unusable: [],
    } as LocalIconsInspected,
    /** What `spook/icons/usages` answers: nothing uses any icon. */
    iconUsages: { icons: {}, not_read: [] } as IconUsages,
    /** Set to make `spook/local_icons/inspect` fail with this error. */
    refuseLocalIcons: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/local_icons/clean` answers, by file name or file. */
    cleanedIcons: {} as Record<string, LocalIconCleaned>,
    /** Every `spook/local_icons/clean` asked, in order. */
    cleanAsked: [] as Record<string, unknown>[],
    /** Every `spook/local_icons/create` asked, in order. */
    createdIcons: [] as Record<string, unknown>[],
    /**
     * What `spook/local_icons/compose` answers. By default the base drawn
     * as a square, and each step a triangle more: a preview that changes.
     */
    composeAnswer: undefined as ComposeAnswer | undefined,
    /** Every `spook/local_icons/compose` asked, in order. */
    composeAsked: [] as Record<string, unknown>[],
    /** Set to make `spook/local_icons/create` fail with this error. */
    refuseCreateIcon: undefined as
      { code: string; message: string } | undefined,
    /** Set to make `spook/local_icons/update` and `delete` fail with this. */
    refuseLocalIconChange: undefined as
      { code: string; message: string } | undefined,
    /** What `spook/iconify/sets` answers. */
    iconifySets: [] as IconifySet[],
    /** What `spook/iconify/search` answers, by page. */
    iconifyPages: [] as IconifyResults[],
    /** What `spook/iconify/icon` answers, by icon. */
    iconifyIcons: {} as Record<string, IconifyIcon>,
    /** Every question to Iconify, in order, without its `type`. */
    iconifyAsked: [] as Record<string, unknown>[],
    /** Set to make every `spook/iconify/` command fail with this error. */
    refuseIconify: undefined as { code: string; message: string } | undefined,
    /** Every image uploaded, by ID, like Home Assistant's image upload. */
    images: {} as Record<string, { name: string; content_type: string }>,
    /** Set to make an image upload fail with this HTTP status. */
    refuseUpload: undefined as number | undefined,
    /** Set to say why, in the answer of a refused upload, like Spook does. */
    refuseUploadMessage: undefined as string | undefined,
    /** What AI agents may do in this home, through Spook. */
    agentTools: handOut({
      tools: AGENT_TOOLS.map((tool) => ({ ...tool })),
      groups_off: [],
      look_only: false,
      instructions: "",
      ask_credit: true,
    }) as AgentTools,
    /** Set to make `spook/agent_tools/list` fail with this error. */
    refuseAgentTools: undefined as
      { code: string; message: string } | undefined,
    /** Set to make `spook/agent_tools/update` fail with this error. */
    refuseAgentToolsUpdate: undefined as
      { code: string; message: string } | undefined,
  };
  // Who listens to which event of Home Assistant's bus.
  const listeners = new Map<string, () => void>();
  let onRules: ((event: SpookRulesEvent) => void) | undefined;
  let onHappiness: ((event: SpookHappinessEvent) => void) | undefined;
  // What `spook/settings/update` waits for, when a test holds it.
  let holdSettingsUpdate: Promise<void> | undefined;
  // Who follows Spook's settings.
  let onSettings: ((event: unknown) => void) | undefined;
  // Who follows what is kept for the user.
  const onUserData = new Set<(event: { value: unknown }) => void>();
  // Who follows X-ray.
  // Every follower of X-ray: a page can follow the home and its links both.
  const onXray = new Set<(event: XrayEvent) => void>();
  // What the next `spook/rules/update` waits for, when a test holds it.
  let holdUpdate: Promise<void> | undefined;
  // What `spook/exclusions/add` and `remove` wait for, when a test holds them.
  let holdChange: Promise<void> | undefined;
  // What the answer of `spook/sessions/remove` waits for, when a test holds it.
  let holdSessionRemove: Promise<void> | undefined;
  // What `lovelace/dashboards/list` waits for, when a test holds it.
  let holdDashboards: Promise<void> | undefined;
  // Counts the shortcuts made, never down: like the backend, an ID stays
  // taken once a shortcut had it, also after that one is removed.
  let shortcutsMade = 0;

  const callWS = vi.fn(async (message: Record<string, unknown>) => {
    switch (message.type) {
      case "repairs/list_issues":
        return { issues: state.issues.map((item) => ({ ...item })) };
      case "repairs/ignore_issue": {
        if (state.refuseIgnoreOf.includes(message.issue_id as string)) {
          throw { code: "unknown_error", message: "No" };
        }
        const found = state.issues.find(
          (item) =>
            item.domain === message.domain &&
            item.issue_id === message.issue_id,
        );
        if (found) {
          found.ignored = message.ignore as boolean;
          found.dismissed_version = found.ignored ? "2026.12.0" : null;
        }
        return null;
      }
      case "frontend/set_user_data": {
        if (state.refuseUserData) {
          throw state.refuseUserData;
        }
        state.userData = structuredClone(
          message.value as Record<string, unknown>,
        );
        for (const callback of onUserData) {
          callback({ value: structuredClone(state.userData) });
        }
        return null;
      }
      case "image/delete":
        delete state.images[message.image_id as string];
        return null;
      case "spook/settings/update": {
        await holdSettingsUpdate;
        if (state.refuseSettingsUpdate) {
          throw state.refuseSettingsUpdate;
        }
        // Every setting the message has, like the backend: text tidied the
        // way Python's `strip()` does, and empty is unset. Counted the way
        // Python counts, by code point, and printable the way Python says.
        // A change that changes nothing tells nobody.
        const before = state.settings;
        for (const key of Object.keys(state.settings)) {
          if (!(key in message)) {
            continue;
          }
          const value = message[key];
          if (typeof value === "number" || typeof value === "boolean") {
            state.settings = { ...state.settings, [key]: value };
          } else if (typeof value === "string" || value === null) {
            const text = value?.replace(PYTHON_SPACES, "") || null;
            if (text !== null && [...text].length > BROWSER_TAB_TITLE_LONGEST) {
              state.settings = before;
              throw {
                code: "invalid_format",
                message: `A title is ${BROWSER_TAB_TITLE_LONGEST} characters at most`,
              };
            }
            if (text !== null && PYTHON_NOT_PRINTABLE.test(text)) {
              state.settings = before;
              throw {
                code: "invalid_format",
                message: "A title is one line of plain text",
              };
            }
            state.settings = { ...state.settings, [key]: text };
          }
        }
        if (
          Object.entries(state.settings).some(
            ([key, value]) => before[key as keyof SpookSettings] !== value,
          )
        ) {
          onSettings?.({ settings: { ...state.settings } });
        }
        return { settings: { ...state.settings } };
      }
      case "spook/agent_tools/list":
        if (state.refuseAgentTools) {
          throw state.refuseAgentTools;
        }
        return structuredClone(state.agentTools);
      case "spook/agent_tools/update": {
        if (state.refuseAgentToolsUpdate) {
          throw state.refuseAgentToolsUpdate;
        }
        // Like the backend: what is left out stays, all or nothing.
        const changes = message as AgentToolsChanges;
        const instructions = changes.instructions?.trim() ?? "";
        if ([...instructions].length > AGENT_INSTRUCTIONS_LONGEST) {
          throw {
            code: "invalid_format",
            message: `Instructions are ${AGENT_INSTRUCTIONS_LONGEST} characters at most`,
          };
        }

        const current = state.agentTools;
        const groupsOff = new Set(current.groups_off);
        for (const [group, on] of Object.entries(changes.groups ?? {})) {
          if (on) {
            groupsOff.delete(group);
          } else {
            groupsOff.add(group);
          }
        }
        state.agentTools = handOut({
          tools: current.tools.map((tool) => ({
            ...tool,
            on: changes.tools?.[tool.name] ?? tool.on,
          })),
          groups_off: [...groupsOff],
          look_only: changes.look_only ?? current.look_only,
          instructions:
            "instructions" in changes ? instructions : current.instructions,
          ask_credit: changes.ask_credit ?? current.ask_credit,
        });
        return structuredClone(state.agentTools);
      }
      case "spook/info":
        return { version: "4.0.0" };
      case "spook/star_ask/get":
        return { ...state.starAsk };
      case "spook/star_ask/answer":
        if (state.refuseStarAnswer) {
          throw state.refuseStarAnswer;
        }
        state.starAsk.answered = true;
        return null;
      case "spook/sidebar_shortcuts/list":
        if (state.refuseShortcuts) {
          throw state.refuseShortcuts;
        }
        return { shortcuts: structuredClone(state.shortcuts) };
      case "spook/sidebar_shortcuts/create":
      case "spook/sidebar_shortcuts/update":
      case "spook/sidebar_shortcuts/delete": {
        if (state.refuseShortcutChange) {
          throw state.refuseShortcutChange;
        }
        const { type, shortcut_id: shortcutId, ...fields } = message;
        if (type === "spook/sidebar_shortcuts/create") {
          // Past the ones a test put there itself, too.
          const taken = new Set(
            state.shortcuts.map((shortcut) => shortcut.shortcut_id),
          );
          let newId: string;
          do {
            shortcutsMade++;
            newId = `shortcut-${shortcutsMade}`;
          } while (taken.has(newId));
          state.shortcuts.push({
            ...(fields as Omit<
              SpookSidebarShortcut,
              "shortcut_id" | "registered"
            >),
            shortcut_id: newId,
            registered: true,
          });
          return { shortcuts: structuredClone(state.shortcuts) };
        }
        const index = state.shortcuts.findIndex(
          (shortcut) => shortcut.shortcut_id === shortcutId,
        );
        if (index === -1) {
          throw { code: "not_found", message: "Shortcut not found" };
        }
        if (type === "spook/sidebar_shortcuts/delete") {
          state.shortcuts.splice(index, 1);
        } else {
          state.shortcuts[index] = { ...state.shortcuts[index]!, ...fields };
        }
        return { shortcuts: structuredClone(state.shortcuts) };
      }
      case "frontend/update_panel":
        if (state.refuseUpdatePanel) {
          throw state.refuseUpdatePanel;
        }
        return null;
      case "spook/sessions/list":
        if (state.refuseSessions) {
          throw state.refuseSessions;
        }
        return structuredClone(state.sessions);
      case "spook/sessions/remove": {
        if (state.refuseSessionRemove) {
          throw state.refuseSessionRemove;
        }
        // Like the backend: never the session that asks, nor one gone.
        const tokens = state.sessions.users.flatMap((user) => user.tokens);
        const found = tokens.find((token) => token.id === message.token_id);
        if (!found) {
          throw { code: "not_found", message: "There is no such session" };
        }
        if (found.is_current) {
          throw { code: "current_session", message: "That is yours" };
        }
        for (const user of state.sessions.users) {
          user.tokens = user.tokens.filter((token) => token !== found);
        }
        // The list as it was when removed: a held answer arrives late, not
        // with what happened meanwhile.
        const answer = structuredClone(state.sessions);
        await holdSessionRemove;
        return answer;
      }
      case "spook/happiness/update":
        if (state.refuseSwitch) {
          throw state.refuseSwitch;
        }
        return null;
      case "spook/happiness/list_found":
        if (state.refuseFound) {
          throw state.refuseFound;
        }
        return { found: structuredClone(state.found) };
      case "spook/happiness/list_things":
        if (state.refuseThings) {
          throw state.refuseThings;
        }
        return { things: structuredClone(state.things) };
      case "spook/inventory/list":
        if (state.refuseInventory) {
          throw state.refuseInventory;
        }
        return structuredClone(state.inventory);
      case "spook/happiness/list_moves":
        if (state.refuseMoves) {
          throw state.refuseMoves;
        }
        return { moves: structuredClone(state.moves) };
      case "spook/editor/saved_documents": {
        if (state.refuseSavedDocuments) {
          throw state.refuseSavedDocuments;
        }
        const ids = message.ids as string[];
        return {
          documents: Object.fromEntries(
            Object.entries(state.savedDocuments).filter(([id]) =>
              ids.includes(id),
            ),
          ),
        };
      }
      case "spook/editor/handoff":
        if (state.refuseHandoff) {
          throw state.refuseHandoff;
        }
        return { ...state.handoff };
      case "spook/editor/web_send":
        if (state.refuseWebSend) {
          throw state.refuseWebSend;
        }
        return null;
      case "spook/editor/studio_send":
        return null;
      case "spook/issues/owners":
        if (state.refuseOwners) {
          throw state.refuseOwners;
        }
        return { owners: structuredClone(state.owners) };
      case "spook/rules/list":
        return { rules: state.rules.map((item) => ({ ...item })) };
      case "spook/exclusions/list":
        if (state.refuseExclusions) {
          throw state.refuseExclusions;
        }
        return structuredClone(state.exclusions);
      case "spook/exclusions/add":
      case "spook/exclusions/remove": {
        await holdChange;
        if (state.refuseChange) {
          throw state.refuseChange;
        }
        const key = LIST_KEYS[message.kind as string];
        if (!key) {
          // Like the backend: a kind it does not know is no success.
          throw { code: "invalid_format", message: "Unknown kind" };
        }
        const ids = new Set(state.exclusions.excluded[key]);
        if (message.type === "spook/exclusions/add") {
          ids.add(message.thing_id as string);
        } else {
          ids.delete(message.thing_id as string);
        }
        state.exclusions.excluded[key] = [...ids].sort();
        return structuredClone(state.exclusions);
      }
      case "spook/exclusions/make_label":
        state.labels = [
          { label_id: "excluded_from_spook", name: "Excluded from Spook" },
        ];
        state.exclusions.label_id = "excluded_from_spook";
        return { label_id: "excluded_from_spook" };
      case "config/label_registry/list":
        return state.labels.map((label) => ({ ...label }));
      case "config/floor_registry/list":
        return state.floors.map((floor) => ({ ...floor }));
      case "lovelace/dashboards/list":
        await holdDashboards;
        if (state.refuseDashboards) {
          throw { code: "unknown_error", message: "No dashboards now" };
        }
        return state.dashboards.map((dashboard) => ({ ...dashboard }));
      case "config_entries/get":
        return state.configEntries.map((entry) => ({ ...entry }));
      case "assist_pipeline/pipeline/list":
        return { pipelines: [], preferred_pipeline: null };
      case "blueprint/list":
        return {};
      case "spook/rules/update": {
        await holdUpdate;
        if (state.refuseUpdate) {
          throw state.refuseUpdate;
        }
        const switches = message.rules as Record<string, boolean>;
        const switched = state.rules.filter((item) => item.rule_id in switches);
        for (const item of switched) {
          item.enabled = switches[item.rule_id]!;
        }
        return { rules: switched.map((item) => ({ ...item })) };
      }
      case "spook/rules/inspect": {
        if (state.refuseInspect) {
          throw state.refuseInspect;
        }
        // Like the backend: without rules, every rule that runs.
        const asked =
          (message.rules as string[] | undefined) ??
          state.rules
            .filter((item) => item.state === "set_up")
            .map((item) => item.rule_id);
        return { rules: [...asked].sort() };
      }
      case "spook/xray/zigbee2mqtt_routes":
        if (state.failZigbee2MqttRoutes) {
          throw state.failZigbee2MqttRoutes;
        }
        return { networks: structuredClone(state.zigbee2mqttRoutes) };
      case "spook/xray/zigbee2mqtt_routes_ask": {
        // Every ask that reached Home Assistant, also one it refused.
        const bridge = message.bridge as string;
        state.zigbee2mqttAsked.push(bridge);
        await state.holdZigbee2MqttAsk;
        if (state.refuseZigbee2MqttAsk) {
          throw state.refuseZigbee2MqttAsk;
        }
        const network = state.zigbee2mqttRoutes.find(
          (each) => each.bridge === bridge,
        );
        if (network === undefined) {
          throw { code: "not_found", message: "There is no bridge." };
        }
        // A request that runs already is answered, not sent again.
        network.asking_since ??= new Date().toISOString();
        return structuredClone(network);
      }
      case "spook/places/list":
        if (state.refusePlaces) {
          throw state.refusePlaces;
        }
        return structuredClone(state.places);
      case "spook/places/update": {
        if (state.refusePlaceUpdate) {
          throw state.refusePlaceUpdate;
        }
        // Spook ticks `floors` or `areas` then: a test sends that tick itself.
        const {
          kind,
          place_id: placeId,
          outside,
        } = message as {
          kind: "floor" | "area";
          place_id: string;
          outside: boolean;
        };
        const known =
          kind === "floor"
            ? state.places.floors.some((floor) => floor.id === placeId)
            : state.places.areas.some((area) => area.id === placeId);
        if (!known) {
          throw {
            code: "not_found",
            message: `There is no ${kind} ${placeId}.`,
          };
        }
        state.places = markPlace(state.places, kind, placeId, outside);
        return structuredClone(state.places);
      }
      case "spook/xray/overview":
        if (state.refuseXray) {
          throw state.refuseXray;
        }
        return structuredClone(state.xray);
      case "spook/xray/connections": {
        if (state.refuseXrayConnections) {
          throw state.refuseXrayConnections;
        }
        const scope =
          typeof message.floor === "string"
            ? { kind: "floor" as const, id: message.floor }
            : typeof message.area === "string"
              ? { kind: "area" as const, id: message.area }
              : { kind: "home" as const };
        const answer = recordedAnswer(state.xray, state.xrayLinks, scope);
        if (answer === null) {
          throw {
            code: "not_found",
            message: "There is no such floor or area.",
          };
        }
        return answer;
      }
      case "spook/xray/energy":
        if (state.refuseXrayEnergy) {
          throw state.refuseXrayEnergy;
        }
        return structuredClone(state.xrayEnergy);
      case "spook/xray/usage_counts":
        if (state.refuseXrayUsageCounts) {
          throw state.refuseXrayUsageCounts;
        }
        return structuredClone(state.xrayUsageCounts);
      case "spook/xray/impact":
        if (state.refuseXrayImpact) {
          throw state.refuseXrayImpact;
        }
        return {
          ...structuredClone(state.xrayImpact),
          thing: { device_id: message.device_id, entity_id: null },
        };
      case "spook/xray/energy_today":
        return structuredClone(state.xrayEnergyToday);
      case "spook/xray/problems":
        if (state.refuseXrayProblems) {
          throw state.refuseXrayProblems;
        }
        return structuredClone(state.xrayProblems);
      case "spook/icons/usages":
        return structuredClone(state.iconUsages);
      case "spook/local_icons/inspect":
        if (state.refuseLocalIcons) {
          throw state.refuseLocalIcons;
        }
        return structuredClone(state.localIcons);
      case "spook/local_icons/clean": {
        const asked: Record<string, unknown> = { ...message };
        delete asked.type;
        state.cleanAsked.push(asked);
        const key = String(message.file ?? message.file_name ?? "");
        const answer = state.cleanedIcons[key];
        if (!answer) {
          throw { code: "not_found", message: `No answer for ${key}` };
        }
        return structuredClone(answer);
      }
      case "spook/local_icons/compose": {
        const asked: Record<string, unknown> = { ...message };
        delete asked.type;
        state.composeAsked.push(asked);
        if (state.composeAnswer) {
          return structuredClone(state.composeAnswer);
        }
        const steps = (message.recipe as { steps: unknown[] }).steps;
        return {
          icon: {
            path: "M4 4H20V20H4Z" + "M2 2L4 2L2 4Z".repeat(steps.length),
            viewBox: "0 0 24 24",
            size: 120,
            notes: [],
          },
        };
      }
      case "spook/local_icons/create": {
        if (state.refuseCreateIcon) {
          throw state.refuseCreateIcon;
        }
        const asked: Record<string, unknown> = { ...message };
        delete asked.type;
        state.createdIcons.push(asked);
        return { icon: `my:${String(message.name)}` };
      }
      case "spook/local_icons/update": {
        if (state.refuseLocalIconChange) {
          throw state.refuseLocalIconChange;
        }
        // Like the backend: the old name stays as an alias.
        const icon = state.localIcons.icons.find(
          (found) => found.name === message.name,
        );
        if (!icon) {
          throw { code: "not_found", message: "There is no such icon" };
        }
        if (Array.isArray(message.keywords)) {
          icon.keywords = message.keywords as string[];
        }
        if (Array.isArray(message.remove_aliases)) {
          const removed = message.remove_aliases as string[];
          icon.aliases = (icon.aliases ?? []).filter(
            (alias) => !removed.includes(alias),
          );
        }
        if (typeof message.new_name === "string") {
          icon.aliases = [...(icon.aliases ?? []), icon.name];
          icon.name = message.new_name;
        }
        return { icon: structuredClone(icon) };
      }
      case "spook/iconify/sets":
      case "spook/iconify/search":
      case "spook/iconify/icon": {
        const asked: Record<string, unknown> = { ...message };
        state.iconifyAsked.push(asked);
        if (state.refuseIconify) {
          throw state.refuseIconify;
        }
        if (message.type === "spook/iconify/sets") {
          return { sets: structuredClone(state.iconifySets) };
        }
        if (message.type === "spook/iconify/search") {
          const page = state.iconifyPages[Number(message.page ?? 0)];
          return structuredClone(page ?? { icons: [], more: false });
        }
        const icon = state.iconifyIcons[String(message.icon)];
        if (!icon) {
          throw { code: "iconify_not_found", message: "No such icon" };
        }
        return structuredClone(icon);
      }
      case "spook/local_icons/delete":
        if (state.refuseLocalIconChange) {
          throw state.refuseLocalIconChange;
        }
        state.localIcons.icons = state.localIcons.icons.filter(
          (icon) => icon.name !== message.name,
        );
        return null;
      case "recorder/statistics_during_period":
        if (state.refusePowerHours) {
          throw state.refusePowerHours;
        }
        return structuredClone(state.powerHours);
      case "spook/xray/always_on":
        if (state.refuseXrayAlwaysOn) {
          throw state.refuseXrayAlwaysOn;
        }
        return structuredClone(state.xrayAlwaysOn);
      case "spook/xray/always_on_meant": {
        // Held first, refused after: a test can have a command fail late.
        await state.holdXrayAlwaysOnMeant;
        if (state.refuseXrayAlwaysOnMeant) {
          throw state.refuseXrayAlwaysOnMeant;
        }
        // Spook ticks `energy` then: a test sends that tick itself.
        const { device_id: deviceId, meant } = message as {
          device_id: string;
          meant: boolean;
        };
        state.xrayAlwaysOn = {
          ...state.xrayAlwaysOn,
          devices: state.xrayAlwaysOn.devices.map((device) =>
            device.device === deviceId
              ? {
                  ...device,
                  meant_on: meant || state.keptMeantOn.includes(deviceId),
                }
              : device,
          ),
        };
        return null;
      }
      default:
        throw new Error(`Not faked: ${String(message.type)}`);
    }
  });

  // Spook's upload, into Home Assistant's image upload: keeps the file under
  // a new ID, with the name and type it was handed.
  let uploads = 0;
  const fetchWithAuth = vi.fn(async (path: string, init?: RequestInit) => {
    if (path !== BROWSER_TAB_ICON_UPLOAD) {
      throw new Error(`Not faked: ${path}`);
    }
    if (state.refuseUpload) {
      return new Response(
        state.refuseUploadMessage === undefined
          ? ""
          : JSON.stringify({ message: state.refuseUploadMessage }),
        { status: state.refuseUpload },
      );
    }

    const file = (init?.body as FormData).get("file") as File;
    const id = String(++uploads).padStart(32, "0");
    state.images[id] = { name: file.name, content_type: file.type };
    return new Response(
      JSON.stringify({ id, name: file.name, content_type: file.type }),
      { status: 200 },
    );
  });

  const hass = fakeHass({
    callWS: callWS as unknown as HomeAssistant["callWS"],
    fetchWithAuth,
    connection: {
      ...fakeHass().connection,
      subscribeEvents: vi.fn(
        async (callback: () => void, eventType: string) => {
          listeners.set(eventType, callback);
          return async () => {
            if (listeners.get(eventType) === callback) {
              listeners.delete(eventType);
            }
          };
        },
      ) as unknown as HomeAssistant["connection"]["subscribeEvents"],
      subscribeMessage: vi.fn(
        async (
          callback: (event: unknown) => void,
          message: { type: string },
        ) => {
          if (message.type === "spook/happiness/subscribe") {
            if (state.refuseHappiness) {
              throw state.refuseHappiness;
            }
            onHappiness = callback;
            callback({ happiness: structuredClone(state.happiness) });
            return async () => {
              if (onHappiness === callback) {
                onHappiness = undefined;
              }
            };
          }
          if (message.type === "spook/settings/subscribe") {
            if (state.refuseSettings) {
              throw state.refuseSettings;
            }
            onSettings = callback;
            callback({ settings: { ...state.settings } });
            return async () => {
              if (onSettings === callback) {
                onSettings = undefined;
              }
            };
          }
          if (message.type === "frontend/subscribe_user_data") {
            onUserData.add(callback);
            callback({ value: structuredClone(state.userData) });
            return async () => {
              onUserData.delete(callback);
            };
          }
          if (message.type === "spook/xray/subscribe") {
            if (state.refuseXraySubscribe) {
              throw state.refuseXraySubscribe;
            }
            onXray.add(callback);
            return async () => {
              onXray.delete(callback);
            };
          }
          if (message.type !== "spook/rules/subscribe") {
            return async () => {};
          }
          if (state.refuseSubscribe) {
            throw state.refuseSubscribe;
          }
          onRules = callback;
          callback({ rules: state.rules.map((item) => ({ ...item })) });
          // Only its own: an old subscription that ends late leaves the
          // new one be.
          return async () => {
            if (onRules === callback) {
              onRules = undefined;
            }
          };
        },
      ) as unknown as HomeAssistant["connection"]["subscribeMessage"],
    },
    localize: vi.fn((key: string, values?: Record<string, unknown>) =>
      values ? `<${key} ${JSON.stringify(values)}>` : `<${key}>`,
    ),
    loadBackendTranslation: vi.fn(async () => hass.localize),
  });

  return {
    hass,
    callWS,
    fetchWithAuth,
    state,
    /** Fires the event Home Assistant fires when any issue changes. */
    fireIssueRegistryUpdated: () => listeners.get(ISSUE_REGISTRY_UPDATED)?.(),
    /** Fires an event of Home Assistant's bus, like `label_registry_updated`. */
    fireEvent: (eventType: string) => listeners.get(eventType)?.(),
    /** Whether anybody listens to this event. */
    listensTo: (eventType: string) => listeners.has(eventType),
    /** Sends an event of `spook/rules/subscribe`, like another tab would. */
    fireRules: (event: SpookRulesEvent) => onRules?.(event),
    /** Sends an event of `spook/happiness/subscribe`. */
    fireHappiness: (event: SpookHappinessEvent) => onHappiness?.(event),
    /** Somebody changed a setting elsewhere, like in another tab. */
    changeSettings: (changes: Partial<SpookSettings>) => {
      state.settings = { ...state.settings, ...changes };
      onSettings?.({ settings: { ...state.settings } });
    },
    /** The user changed what is kept for them, like in another browser. */
    changeUserData: (value: Record<string, unknown>) => {
      state.userData = value;
      for (const callback of onUserData) {
        callback({ value: structuredClone(value) });
      }
    },
    /** Holds every `spook/settings/update` until the returned call lets go. */
    holdSettingsUpdates: () => {
      let release!: () => void;
      holdSettingsUpdate = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        holdSettingsUpdate = undefined;
        release();
      };
    },
    /** Spook unloads: the last event of the settings subscription. */
    settingsUnloaded: () => {
      const callback = onSettings;
      onSettings = undefined;
      callback?.({ not_loaded: true });
    },
    /** Something in the home changed: X-ray's subscription ticks. */
    tickXray: (event: XrayEvent = { changed: ["states"], areas: [] }) => {
      for (const callback of [...onXray]) {
        callback(event);
      }
    },
    /** Spook unloads: the last event of X-ray's subscription. */
    xrayUnloaded: () => {
      const callbacks = [...onXray];
      onXray.clear();
      for (const callback of callbacks) {
        callback({ not_loaded: true });
      }
    },
    /** Whether the panel follows X-ray right now. */
    followsXray: () => onXray.size > 0,
    /** Whether the panel follows Spook's settings right now. */
    followsSettings: () => onSettings !== undefined,
    /** Whether the panel follows the happiness right now. */
    followsHappiness: () => onHappiness !== undefined,
    /** Holds every list of dashboards until the returned call lets go. */
    holdDashboards: () => {
      let release!: () => void;
      holdDashboards = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        holdDashboards = undefined;
        release();
      };
    },
    /** Holds every change to the list until the returned call lets go. */
    holdChanges: () => {
      let release!: () => void;
      holdChange = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        holdChange = undefined;
        release();
      };
    },
    /** Holds every answer to `spook/sessions/remove` until the returned call lets go. */
    holdSessionRemoves: () => {
      let release!: () => void;
      holdSessionRemove = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        holdSessionRemove = undefined;
        release();
      };
    },
    /** Holds every `spook/rules/update` until the returned call lets go. */
    holdUpdates: () => {
      let release!: () => void;
      holdUpdate = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        holdUpdate = undefined;
        release();
      };
    },
  };
};

/** The overview of a home for X-ray, empty unless told otherwise. */
/** What `spook/xray/problems` answers: nothing wants a look, unless told. */
export const problemsAnswer = (
  overrides: Partial<XrayProblems> = {},
): XrayProblems => ({
  low_at: { level: 20, from: "spook_settings" },
  counts: { devices: 0, unreachable: 0, low: 0, repairs: 0, not_in_house: 0 },
  places: [],
  devices: {},
  repairs: {},
  not_in_house: [],
  ...overrides,
});

/**
 * The floors and areas with one marked outside, or no longer, by the rule of
 * the backend (`house/outside.py`): an area marked itself is outside by
 * `area`, one on a floor marked outside by `floor`.
 */
export const markPlace = (
  places: SpookPlaces,
  kind: "floor" | "area",
  placeId: string,
  outside: boolean,
): SpookPlaces => {
  const floors = places.floors.map((floor) =>
    kind === "floor" && floor.id === placeId ? { ...floor, outside } : floor,
  );
  const floorOutside = new Set(
    floors.filter((floor) => floor.outside).map((floor) => floor.id),
  );
  const areas = places.areas.map((area) => {
    const marked =
      kind === "area" && area.id === placeId
        ? outside
        : area.outside_from === "area";
    const byFloor = area.floor !== null && floorOutside.has(area.floor);
    return {
      ...area,
      outside: marked || byFloor,
      outside_from: marked
        ? ("area" as const)
        : byFloor
          ? ("floor" as const)
          : null,
    };
  });
  return { floors, areas };
};

export const xrayOverview = (
  overrides: Partial<XrayOverview> = {},
): XrayOverview => ({
  floors: [],
  areas: [],
  devices: [],
  no_room: [],
  services: [],
  counts: {
    floors: 0,
    areas: 0,
    devices: 0,
    things: 0,
    entities: 0,
    hubs: 0,
    no_room: 0,
    services: 0,
    unavailable: 0,
    disabled: 0,
  },
  ...overrides,
});

/**
 * The panel, on one of its pages, opened by one of its doors. Narrow, Home
 * Assistant folds its sidebar away.
 */
export const mountPanel = async (
  hass: HomeAssistant,
  path = "/",
  door: Door = "spook",
  narrow = false,
) => {
  const router = createRouter({ history: createMemoryHistory(), routes });
  await router.push(path);

  // What Home Assistant hands the panel. A test replaces it the way Home
  // Assistant does, like after a change of language.
  const hassRef = shallowRef(hass);
  const wrapper = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [router, ui],
      provide: {
        [HASS as symbol]: hassRef,
        [DOOR as symbol]: door,
        [NARROW as symbol]: ref(narrow),
      },
    },
  });
  await router.isReady();
  await flushPromises();

  // Nuxt UI keeps its toasts in module state, not in the app: without this,
  // the toasts of one test show up again in the panel of the next, each
  // counting down frame by frame in every panel a test left mounted.
  onTestFinished(() => {
    wrapper.vm.$.appContext.app.runWithContext(() => useToast().clear());
  });

  return { wrapper, router, hassRef };
};

/**
 * The icons of a Home Assistant: the Material Design Icons files it serves,
 * cut in two chunks the way it cuts them, and the sets in
 * `window.customIcons`. Spook's own, one more, and one whose list fails.
 */
export const MDI_FILES: Record<string, unknown> = {
  "iconMetadata.json": {
    version: "7.4.47",
    parts: [{ file: "first" }, { start: "m", file: "second" }],
  },
  "first.json": { "chart-box": "M1", ghost: "M2", hammer: "M3" },
  "second.json": {
    "math-log": "M4",
    "robot-vacuum": "M5",
    "rocket-launch": "M6",
  },
  "iconList.json": [
    { name: "chart-box", keywords: ["graph"] },
    { name: "ghost", keywords: ["halloween"] },
    { name: "hammer", keywords: ["tool"] },
    { name: "math-log", keywords: [] },
    { name: "robot-vacuum", keywords: ["Roomba", "cleaning"] },
  ],
};

export const SPOOK_ICONS = [
  { name: "ghost", keywords: ["spook", "boo"] },
  { name: "vacuum-ghost", keywords: ["cleaning"] },
];

export const homeAssistantIcons = () => {
  const fetchMdi = vi.fn<
    (url: URL | string, init?: RequestInit) => Promise<Response>
  >(async (url) => {
    const file = new URL(url).pathname.replace("/static/mdi/", "");
    return file in MDI_FILES
      ? new Response(JSON.stringify(MDI_FILES[file]))
      : new Response("", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMdi);

  // The older way: only how to draw. `phu` is in both, and the one in
  // `customIcons` wins, like in the frontend.
  (window as { customIconsets?: unknown }).customIconsets = {
    old: async (name: string) => ({ path: `O-${name}` }),
    phu: async () => ({ path: "not this one" }),
  };
  (window as { customIcons?: unknown }).customIcons = {
    // Listed after the others on purpose: Spook's still come first.
    zigzag: {
      getIcon: async () => ({ path: "Z" }),
      getIconList: async () => [{ name: "zap" }],
    },
    broken: {
      getIcon: async () => {
        throw new Error("Not today");
      },
      getIconList: async () => {
        throw new Error("Not today");
      },
    },
    // A set that draws, but lists nothing.
    phu: { getIcon: async (name: string) => ({ path: `P-${name}` }) },
    spook: {
      getIcon: async (name: string) => ({
        path: `S-${name}`,
        viewBox: "0 0 48 48",
      }),
      getIconList: async () => SPOOK_ICONS,
    },
  };
  return { fetchMdi };
};
