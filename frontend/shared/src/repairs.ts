/**
 * Home Assistant's own repairs, as far as Spook's frontends read them.
 *
 * These are core's commands, not Spook's: `repairs/list_issues` and
 * `repairs/ignore_issue`, the same ones Settings, Repairs uses. Fixing an
 * issue is not here. A fix flow belongs to Home Assistant's own dialog.
 *
 * Who may: everybody who is logged in. Neither command checks for an
 * administrator, and the issue registry event is on the list of events
 * every user may subscribe to. Where only an administrator should act, the
 * frontend that shows the button decides.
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
 * translation key `user_issue`, or `user_issue_not_fixable` for one without
 * a Submit button), but they are that person's own, not something Spook
 * found. Nor is the note Spook puts on top of its first findings, right
 * after it was set up (translation key `welcome`).
 */
const NOT_FINDINGS = new Set([
  "user_issue",
  "user_issue_not_fixable",
  "welcome",
]);

export const isSpookFinding = (issue: RepairsIssue): boolean =>
  issue.domain === DOMAIN && !NOT_FINDINGS.has(issue.translation_key ?? "");

/** Whether this is the note Spook puts on top of its first findings. */
export const isWelcomeNote = (issue: RepairsIssue): boolean =>
  issue.domain === DOMAIN && issue.translation_key === "welcome";

/**
 * The title of an issue, in the language of the frontend. Exactly the way
 * Home Assistant's own Repairs puts it together, fallback included, so an
 * issue reads the same on a dashboard as in Settings.
 */
export const issueTitle = (
  hass: HomeAssistant,
  issue: Pick<
    RepairsIssue,
    "domain" | "issue_id" | "translation_key" | "translation_placeholders"
  >,
): string =>
  hass.localize(
    `component.${issue.domain}.issues.${issue.translation_key || issue.issue_id}.title`,
    issue.translation_placeholders || {},
  ) || `${issue.domain}: ${issue.translation_key || issue.issue_id}`;

/**
 * The name of the integration that raised an issue, like "Spook" or
 * "Philips Hue". Needs the `title` translations, see
 * `loadIssueTranslations`.
 */
export const integrationName = (
  hass: HomeAssistant,
  issue: RepairsIssue,
): string => hass.localize(`component.${issue.domain}.title`) || issue.domain;

/**
 * Loads the titles of the issues of these integrations for `issueTitle`,
 * and their names for `integrationName`. Spook's only, without a list.
 * Cheap after the first call: the frontend keeps what it loaded.
 */
export const loadIssueTranslations = async (
  hass: HomeAssistant,
  domains: string | string[] = DOMAIN,
): Promise<void> => {
  await Promise.all([
    hass.loadBackendTranslation("issues", domains),
    hass.loadBackendTranslation("title", domains),
  ]);
};

/** Worst first, and within a severity the newest first. */
export const sortIssues = (issues: RepairsIssue[]): RepairsIssue[] =>
  [...issues].sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      b.created.localeCompare(a.created),
  );

/** How many open issues there are of each severity. */
export const countBySeverity = (
  issues: RepairsIssue[],
): Record<Severity, number> => {
  const counts = { critical: 0, error: 0, warning: 0 };
  for (const issue of issues) {
    if (!issue.ignored && issue.severity in counts) {
      counts[issue.severity] += 1;
    }
  }
  return counts;
};

export interface RepairsIssuesFollower {
  /** Reads the list again. Resolves once the newest list is handed out. */
  refresh(): Promise<void>;
  /** Stops following. Nothing is handed out after this. */
  stop(): void;
}

/**
 * Follows every issue in Home Assistant, for as long as something shows
 * them. Hands out the whole list right away, and again whenever the issue
 * registry changes: an integration raises one, somebody fixes one in
 * Settings, or ignores one.
 *
 * Home Assistant sends no list with that event, only that something
 * changed, so every change is one `repairs/list_issues`. Home Assistant's
 * own frontend does the same on every page. A burst of changes, like at
 * startup, is one read under way and one more after it, never a pile.
 *
 * Takes a function for `hass`, so it always asks with the newest one.
 */
export const followRepairsIssues = (
  hass: () => HomeAssistant,
  onIssues: (issues: RepairsIssue[]) => void,
  onError: (error: unknown) => void,
): RepairsIssuesFollower => {
  const { connection } = hass();
  let stopped = false;
  let reading: Promise<void> | undefined;
  let readAgain = false;

  const read = async (): Promise<void> => {
    if (reading) {
      readAgain = true;
      return reading;
    }

    reading = (async () => {
      do {
        readAgain = false;
        try {
          const issues = await fetchRepairsIssues(hass());
          if (!stopped) {
            onIssues(issues);
          }
        } catch (error) {
          if (!stopped) {
            onError(error);
          }
        }
      } while (readAgain && !stopped);
    })();

    try {
      await reading;
    } finally {
      reading = undefined;
    }
  };

  // Back after a restart or a dropped network: whatever changed meanwhile
  // came without an event.
  const reconnected = () => void read();
  connection.addEventListener("ready", reconnected);

  let unsubscribe: (() => Promise<void>) | undefined;
  connection
    .subscribeEvents(() => void read(), ISSUE_REGISTRY_UPDATED)
    .then((stop) => {
      if (stopped) {
        void stop().catch(() => {
          // Gone with the connection already.
        });
        return;
      }
      unsubscribe = stop;
    })
    .catch(() => {
      // Without the event, the list is read once, and again on every
      // refresh. Still right, only not live.
    });

  void read();

  return {
    refresh: read,
    stop: () => {
      stopped = true;
      connection.removeEventListener("ready", reconnected);
      void unsubscribe?.().catch(() => {
        // Gone with the connection already.
      });
    },
  };
};
