/**
 * A Home Assistant for the panel's tests: a few issues, Spook's version,
 * and every websocket command the panel sends written down.
 */
import ui from "@nuxt/ui/vue-plugin";
import type { HomeAssistant } from "@spook/shared/hass";
import type { RepairsIssue } from "@spook/shared/repairs";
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

export const homeAssistant = (issues: RepairsIssue[] = []) => {
  const state = { issues: [...issues] };
  let onIssueRegistryUpdated: (() => void) | undefined;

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
      default:
        throw new Error(`Not faked: ${String(message.type)}`);
    }
  });

  const hass = fakeHass({
    callWS: callWS as unknown as HomeAssistant["callWS"],
    connection: {
      ...fakeHass().connection,
      subscribeEvents: vi.fn(async (callback: () => void) => {
        onIssueRegistryUpdated = callback;
        return async () => {
          onIssueRegistryUpdated = undefined;
        };
      }),
      subscribeMessage: vi.fn(async () => async () => {}),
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
    fireIssueRegistryUpdated: () => onIssueRegistryUpdated?.(),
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
