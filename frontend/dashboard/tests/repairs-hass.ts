/**
 * A Home Assistant with an issue registry, for the repairs card and badge:
 * `repairs/list_issues` and `repairs/ignore_issue` answer from it, and a
 * test can change it and fire the event.
 */
import { vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import type { RepairsIssue } from "@spook/shared/repairs";
import { fakeHass } from "../../shared/tests/fake-hass";

export const issue = (overrides: Partial<RepairsIssue> = {}): RepairsIssue => ({
  domain: "spook",
  issue_id: "automation_unknown_entity_references_automation.lights",
  issue_domain: "automation",
  severity: "warning",
  created: "2026-11-25T08:00:00+00:00",
  ignored: false,
  dismissed_version: null,
  is_fixable: false,
  learn_more_url: null,
  translation_key: "automation_unknown_entity_references",
  translation_placeholders: { automation: "Lights" },
  ...overrides,
});

export const repairsHass = (
  issues: RepairsIssue[] = [],
  { isAdmin = true }: { isAdmin?: boolean } = {},
) => {
  const registry = { issues: issues.map((item) => ({ ...item })) };
  let onChange: (() => void) | undefined;

  const callWS = vi.fn(async (message: Record<string, unknown>) => {
    switch (message.type) {
      case "repairs/list_issues":
        return { issues: registry.issues.map((item) => ({ ...item })) };
      case "repairs/ignore_issue": {
        const found = registry.issues.find(
          (item) =>
            item.domain === message.domain &&
            item.issue_id === message.issue_id,
        );
        if (found) {
          found.ignored = message.ignore as boolean;
        }
        return null;
      }
      default:
        throw new Error(`Not faked: ${String(message.type)}`);
    }
  });

  const hass: HomeAssistant = fakeHass({
    user: { id: "abc", name: "Frenck", is_admin: isAdmin },
    callWS: callWS as unknown as HomeAssistant["callWS"],
    connection: {
      ...fakeHass().connection,
      subscribeEvents: vi.fn(async (callback: () => void) => {
        onChange = callback;
        return async () => {
          onChange = undefined;
        };
      }),
    },
    localize: vi.fn((key: string, values?: Record<string, unknown>) =>
      values ? `<${key} ${JSON.stringify(values)}>` : `<${key}>`,
    ),
    loadBackendTranslation: vi.fn(async () => hass.localize),
  });

  return {
    hass,
    callWS,
    registry,
    /** The issue registry changed, like Home Assistant says it did. */
    changed: () => onChange?.(),
    isSubscribed: () => onChange !== undefined,
  };
};

/** Lets every pending read and render finish. */
export const settle = async (element?: {
  updateComplete: Promise<boolean>;
}) => {
  for (let round = 0; round < 3; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await element?.updateComplete;
  }
};
