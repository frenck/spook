/**
 * A Home Assistant for the panel's tests: a few issues, Spook's version,
 * and every websocket command the panel sends written down.
 */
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
import type { HappinessThing } from "@spook/shared/websocket/happiness-list-things";
import type { Inventory } from "@spook/shared/websocket/inventory-list";
import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import type { SpookRule } from "@spook/shared/websocket/rules-list";
import type { SpookRulesEvent } from "@spook/shared/websocket/rules-subscribe";
import { flushPromises, mount } from "@vue/test-utils";
import { vi } from "vitest";
import { shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { routes } from "vue-router/auto-routes";
import { fakeHass } from "../../shared/tests/fake-hass";
import App from "../src/App.vue";
import { HASS } from "../src/hass";
import type { PreviewFeature } from "../src/labs";
import type { SpookSettings } from "@spook/shared/websocket/settings-subscribe";
import type { SpookSidebarShortcut } from "@spook/shared/websocket/sidebar-shortcuts-list";
import type { SpookSessions } from "@spook/shared/websocket/sessions-list";
import type { SpookStarAsk } from "@spook/shared/websocket/star-ask-get";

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

/** One of Spook's preview features in Labs, off unless told otherwise. */
export const previewFeature = (
  overrides: Partial<PreviewFeature> = {},
): PreviewFeature => ({
  preview_feature: "dashboard_elements",
  domain: "spook",
  enabled: false,
  is_built_in: false,
  feedback_url: "https://github.com/frenck/spook/discussions",
  learn_more_url: "https://spook.boo/dashboards",
  report_issue_url: "https://github.com/frenck/spook/issues",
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
    /** What `spook/happiness/list_moves` answers, the oldest first. */
    moves: [] as HappinessMove[],
    /** Set to make `spook/happiness/list_moves` fail with this error. */
    refuseMoves: undefined as { code: string; message: string } | undefined,
    /** What `spook/happiness/list_things` answers. */
    things: [] as HappinessThing[],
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
    /** What Labs knows, of every integration. */
    labs: [] as PreviewFeature[],
    /** Set to make `labs/list` fail with this error. */
    refuseLabs: undefined as { code: string; message: string } | undefined,
    /** Set to make `labs/update` fail with this error. */
    refuseLabsUpdate: undefined as
      { code: string; message: string } | undefined,
    /** Spook's own settings, as `spook/settings/subscribe` sends them. */
    settings: {
      low_battery_level: 20,
      unused_custom_integrations_grace_days: 7,
      tidiness_grace_days: 1,
      happiness_counts_after_hours: 24,
      failed_integrations_after_minutes: 15,
      backup_late_days: 1,
    } as SpookSettings,
    /** Set to make `spook/settings/subscribe` fail with this error. */
    refuseSettings: undefined as { code: string; message: string } | undefined,
    /** Set to make `spook/settings/update` fail with this error. */
    refuseSettingsUpdate: undefined as
      { code: string; message: string } | undefined,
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
    /** What `frontend/get_translations` answers, by full key. */
    translations: {} as Record<string, string>,
    /** Set to make `frontend/get_translations` fail with this error. */
    refuseTranslations: undefined as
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
  // Who follows which preview feature, by its key.
  const onLabs = new Map<string, (event: PreviewFeature) => void>();
  // What the next `spook/rules/update` waits for, when a test holds it.
  let holdUpdate: Promise<void> | undefined;
  // What `spook/exclusions/add` and `remove` wait for, when a test holds them.
  let holdChange: Promise<void> | undefined;
  // What the answer of `spook/sessions/remove` waits for, when a test holds it.
  let holdSessionRemove: Promise<void> | undefined;
  // What `frontend/get_translations` waits for, when a test holds it.
  let holdTranslations: Promise<void> | undefined;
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
      case "spook/settings/update": {
        await holdSettingsUpdate;
        if (state.refuseSettingsUpdate) {
          throw state.refuseSettingsUpdate;
        }
        // Every setting the message has, like the backend.
        for (const key of Object.keys(state.settings)) {
          const value = message[key];
          if (typeof value === "number") {
            state.settings = { ...state.settings, [key]: value };
          }
        }
        onSettings?.({ settings: { ...state.settings } });
        return { settings: { ...state.settings } };
      }
      case "frontend/get_translations":
        await holdTranslations;
        if (state.refuseTranslations) {
          throw state.refuseTranslations;
        }
        return { resources: { ...state.translations } };
      case "labs/list":
        if (state.refuseLabs) {
          throw state.refuseLabs;
        }
        return { features: structuredClone(state.labs) };
      case "labs/update": {
        if (state.refuseLabsUpdate) {
          throw state.refuseLabsUpdate;
        }
        const found = state.labs.find(
          (item) =>
            item.domain === message.domain &&
            item.preview_feature === message.preview_feature,
        );
        if (!found) {
          throw { code: "not_found", message: "Preview feature not found" };
        }
        found.enabled = message.enabled as boolean;
        return null;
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
      case "spook/happiness/list_things":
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
      default:
        throw new Error(`Not faked: ${String(message.type)}`);
    }
  });

  const hass = fakeHass({
    callWS: callWS as unknown as HomeAssistant["callWS"],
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
          if (message.type === "labs/subscribe") {
            const key = (message as { preview_feature?: string })
              .preview_feature!;
            onLabs.set(key, callback as (event: PreviewFeature) => void);
            const found = state.labs.find(
              (item) => item.preview_feature === key,
            );
            callback(structuredClone(found));
            return async () => {
              if (onLabs.get(key) === callback) {
                onLabs.delete(key);
              }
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
    /**
     * Switches a preview feature the way Labs does from elsewhere, and
     * tells whoever follows it.
     */
    switchInLabs: (key: string, enabled: boolean) => {
      const found = state.labs.find((item) => item.preview_feature === key);
      if (found) {
        found.enabled = enabled;
        onLabs.get(key)?.(structuredClone(found));
      }
    },
    /** Somebody changed a setting elsewhere, like in another tab. */
    changeSettings: (changes: Partial<SpookSettings>) => {
      state.settings = { ...state.settings, ...changes };
      onSettings?.({ settings: { ...state.settings } });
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
    /** Whether the panel follows Spook's settings right now. */
    followsSettings: () => onSettings !== undefined,
    /** The preview features the panel follows right now. */
    followedFeatures: () => [...onLabs.keys()].sort(),
    /** Whether the panel follows the happiness right now. */
    followsHappiness: () => onHappiness !== undefined,
    /** Holds every ask for strings until the returned call lets go. */
    holdTranslations: () => {
      let release!: () => void;
      holdTranslations = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        holdTranslations = undefined;
        release();
      };
    },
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

/** The panel, on one of its pages. */
export const mountPanel = async (hass: HomeAssistant, path = "/") => {
  const router = createRouter({ history: createMemoryHistory(), routes });
  await router.push(path);

  // What Home Assistant hands the panel. A test replaces it the way Home
  // Assistant does, like after a change of language.
  const hassRef = shallowRef(hass);
  const wrapper = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [router, ui],
      provide: { [HASS as symbol]: hassRef },
    },
  });
  await router.isReady();
  await flushPromises();
  return { wrapper, router, hassRef };
};
