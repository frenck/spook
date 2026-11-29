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
import type { SpookExclusions } from "@spook/shared/websocket/exclusions-list";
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
  state: "set_up",
  looking: false,
  last_look: null,
  ...overrides,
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
    /** What `spook/exclusions/list` answers. */
    exclusions: {
      label_id: "excluded_from_spook",
      entities: [],
      devices: [],
      areas: [],
    } as SpookExclusions,
    /** Set to make `spook/exclusions/list` fail with this error. */
    refuseExclusions: undefined as
      { code: string; message: string } | undefined,
    /** The label registry. */
    labels: [{ label_id: "excluded_from_spook", name: "Excluded from Spook" }],
  };
  // Who listens to which event of Home Assistant's bus.
  const listeners = new Map<string, () => void>();
  let onRules: ((event: SpookRulesEvent) => void) | undefined;
  // What the next `spook/rules/update` waits for, when a test holds it.
  let holdUpdate: Promise<void> | undefined;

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
      case "spook/exclusions/list":
        if (state.refuseExclusions) {
          throw state.refuseExclusions;
        }
        return structuredClone(state.exclusions);
      case "config/label_registry/list":
        return state.labels.map((label) => ({ ...label }));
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
