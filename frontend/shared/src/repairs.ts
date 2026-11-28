/**
 * Home Assistant's own repairs, as far as Spook's frontends read them.
 *
 * These are core's commands, not Spook's: `repairs/list_issues` and
 * `repairs/ignore_issue`, the same ones Settings, Repairs uses. Fixing an
 * issue is not here. A fix flow belongs to Home Assistant's own dialog.
 */
import type { HomeAssistant } from "./hass";

const DOMAIN = "spook";

/** The event Home Assistant fires when any issue is added, changed or gone. */
export const ISSUE_REGISTRY_UPDATED = "repairs_issue_registry_updated";

/** How bad an issue is, worst first. */
export const SEVERITIES = ["critical", "error", "warning"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** One issue, as `repairs/list_issues` hands it out. */
export interface RepairsIssue {
  /** The integration that raised it. */
  domain: string;
  issue_id: string;
  /** What the issue is about, like `automation`. Often the same as `domain`. */
  issue_domain: string | null;
  severity: Severity;
  /** When it was raised, as an ISO date. */
  created: string;
  /** Whether somebody pressed ignore on it. */
  ignored: boolean;
  /** The version of Home Assistant it was ignored on, or null. */
  dismissed_version: string | null;
  is_fixable: boolean;
  learn_more_url: string | null;
  translation_key: string | null;
  translation_placeholders: Record<string, string> | null;
}

/**
 * Every open issue in Home Assistant, from any integration. Issues of a
 * disabled config entry are left out by Home Assistant itself.
 */
export const fetchRepairsIssues = async (
  hass: HomeAssistant,
): Promise<RepairsIssue[]> =>
  (
    await hass.callWS<{ issues: RepairsIssue[] }>({
      type: "repairs/list_issues",
    })
  ).issues;

/** Ignores an issue, or takes that back with `ignore` false. */
export const ignoreRepairsIssue = (
  hass: HomeAssistant,
  issue: Pick<RepairsIssue, "domain" | "issue_id">,
  ignore: boolean,
): Promise<void> =>
  hass.callWS<void>({
    type: "repairs/ignore_issue",
    domain: issue.domain,
    issue_id: issue.issue_id,
    ignore,
  });

/**
 * Whether Spook found this issue. Everything Spook raises is filed under its
 * own domain. Except the issues somebody made with the `repairs.create`
 * action: those are filed under Spook too (`user_` in front of their ID,
 * translation key `user_issue`), but they are that person's own, not
 * something Spook found.
 */
export const isSpookFinding = (issue: RepairsIssue): boolean =>
  issue.domain === DOMAIN && issue.translation_key !== "user_issue";

/** The title of an issue, in the language of the frontend. */
export const issueTitle = (hass: HomeAssistant, issue: RepairsIssue): string =>
  hass.localize(
    `component.${issue.domain}.issues.${issue.translation_key ?? issue.issue_id}.title`,
    issue.translation_placeholders ?? undefined,
  ) || issue.issue_id;

/**
 * Loads the titles of Spook's issues for `issueTitle`. Cheap after the
 * first call.
 */
export const loadIssueTranslations = async (
  hass: HomeAssistant,
): Promise<void> => {
  await hass.loadBackendTranslation("issues", DOMAIN);
};
