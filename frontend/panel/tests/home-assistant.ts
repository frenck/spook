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
  };
  // Who listens to which event of Home Assistant's bus.
  const listeners = new Map<string, () => void>();
  let onRules: ((event: SpookRulesEvent) => void) | undefined;
  // What the next `spook/rules/update` waits for, when a test holds it.
  let holdUpdate: Promise<void> | undefined;
  // What `spook/exclusions/add` and `remove` wait for, when a test holds them.
  let holdChange: Promise<void> | undefined;
  // What `lovelace/dashboards/list` waits for, when a test holds it.
  let holdDashboards: Promise<void> | undefined;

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
      case "spook/info":
        return { version: "4.0.0" };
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
          callback: (event: SpookRulesEvent) => void,
          message: { type: string },
        ) => {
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

  const wrapper = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [router, ui],
      provide: { [HASS as symbol]: shallowRef(hass) },
    },
  });
  await router.isReady();
  await flushPromises();
  return { wrapper, router };
};
