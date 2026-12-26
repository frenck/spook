/**
 * Spook's findings by thing, the way the Findings page shows them: one
 * group for each thing the findings are about, and one for what is about
 * no one thing, across the home.
 *
 * The issues say what is wrong, Spook says what each one is about, and the
 * happiness by thing says what putting it right adds and why a finding
 * broke. This only groups, orders and adds up. Plain functions, so the
 * tests need no Home Assistant.
 */
import { referralLink } from "@spook/shared/referral";
import {
  SEVERITIES,
  sortIssues,
  type RepairsIssue,
  type Severity,
} from "@spook/shared/repairs";
import type { DropdownMenuItem } from "@nuxt/ui";
import type {
  HappinessThing,
  HappinessThingCheck,
} from "@spook/shared/websocket/happiness-list-things";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";
import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import { checkGain } from "./things";

/** How the Findings page shows them. Forever, once shipped: it is in the address. */
export const FINDINGS_VIEWS = ["thing", "room", "urgent"] as const;
export type FindingsView = (typeof FINDINGS_VIEWS)[number];

/** The query key that carries the view. By thing goes without it. */
export const VIEW = "view";

/** The view an address asks for: by thing, unless it names another. */
export const viewOf = (value: unknown): FindingsView =>
  FINDINGS_VIEWS.includes(value as FindingsView)
    ? (value as FindingsView)
    : "thing";

/**
 * Whether a finding this bad needs somebody soon. Only errors and worse
 * get a colour: a warning is something to look at when there is time.
 */
export const isUrgent = (severity: Severity): boolean =>
  severity === "critical" || severity === "error";

/** What each severity looks like, on a row and in a group. */
export const SEVERITY_ICONS: Record<Severity, string> = {
  critical: "i-mdi-alert-octagon-outline",
  error: "i-mdi-alert-circle-outline",
  warning: "i-mdi-alert-outline",
};

// Something newer than this frontend counts as a warning, the way a row
// shows it.
const rank = (severity: Severity) => {
  const index = SEVERITIES.indexOf(severity);
  return index === -1 ? SEVERITIES.indexOf("warning") : index;
};

/** One key for a thing, the same for an owner and a thing of the happiness. */
export const ownerKey = (owner: { kind: string; thing_id: string }): string =>
  `${owner.kind}|${owner.thing_id}`;

/**
 * Whether a thing is of a kind that can have a document VS Code opens: an
 * automation, a script or a dashboard. Spook knows whether it has one.
 */
export const mayHaveDocument = (owner: SpookIssueOwner): boolean =>
  owner.kind === "dashboard" ||
  (owner.kind === "entity" && /^(automation|script)\./.test(owner.thing_id));

/** The findings about one thing, or about no one thing. */
export interface FindingGroup {
  /** The thing's `ownerKey`, or empty across the home. */
  key: string;
  /** What the findings are about. None across the home. */
  owner: SpookIssueOwner | undefined;
  /** Worst first, then the newest. */
  issues: RepairsIssue[];
  /** The worst of them. */
  worst: Severity;
  /** What putting them right adds to Spook's happiness, as far as it says. */
  gain: number;
}

export interface GroupHelpers {
  /** What an issue is about, when Spook said so. */
  ownerOf: (issue: RepairsIssue) => SpookIssueOwner | undefined;
  /** What putting these issues about this thing right adds. */
  gainOf: (owner: SpookIssueOwner, issues: readonly RepairsIssue[]) => number;
  /** What a person calls the thing, to order by. */
  nameOf: (owner: SpookIssueOwner) => string;
  language: string;
}

/**
 * The findings by thing. The worst first, so what needs somebody soon is
 * on top. Then what cheers Spook up most, then the thing with the most
 * findings, then by name. What is about no one thing goes last among the
 * groups as bad as it is.
 */
export const groupFindings = (
  issues: readonly RepairsIssue[],
  { ownerOf, gainOf, nameOf, language }: GroupHelpers,
): FindingGroup[] => {
  const byOwner = new Map<
    string,
    { owner: SpookIssueOwner | undefined; issues: RepairsIssue[] }
  >();
  for (const issue of issues) {
    const owner = ownerOf(issue);
    const key = owner ? ownerKey(owner) : "";
    const group = byOwner.get(key);
    if (group) {
      group.issues.push(issue);
    } else {
      byOwner.set(key, { owner, issues: [issue] });
    }
  }

  // Asked once a thing, not once a comparison.
  const names = new Map<string, string>();
  const groups = [...byOwner.entries()].map(
    ([key, { owner, issues: grouped }]): FindingGroup => {
      names.set(key, owner ? nameOf(owner) : "");
      const sorted = sortIssues(grouped);
      const worst = sorted.reduce<Severity>(
        (worstYet, issue) =>
          rank(issue.severity) < rank(worstYet) ? issue.severity : worstYet,
        "warning",
      );
      return {
        key,
        owner,
        issues: sorted,
        worst,
        gain: owner ? gainOf(owner, sorted) : 0,
      };
    },
  );

  return groups.sort(
    (first, second) =>
      rank(first.worst) - rank(second.worst) ||
      Number(first.owner === undefined) - Number(second.owner === undefined) ||
      second.gain - first.gain ||
      second.issues.length - first.issues.length ||
      names.get(first.key)!.localeCompare(names.get(second.key)!, language) ||
      first.key.localeCompare(second.key),
  );
};

/**
 * Whether a group shows its findings right away. One finding has nothing
 * to fold away. More wait behind their count, unless one of them needs
 * somebody soon, or is the one the page came back to.
 */
export const opensAtFirst = (
  group: Pick<FindingGroup, "issues" | "worst">,
  cameBack?: (issue: RepairsIssue) => boolean,
): boolean =>
  group.issues.length === 1 ||
  isUrgent(group.worst) ||
  (cameBack !== undefined && group.issues.some(cameBack));

/** The things of Spook's happiness, by `ownerKey`. */
export const thingsByOwner = (
  things: readonly HappinessThing[],
): Map<string, HappinessThing> =>
  new Map(things.map((thing) => [ownerKey(thing), thing]));

/**
 * The checks on a thing that filed one of these issues, by issue ID: where
 * the findings of an issue are, and why they broke.
 *
 * Only a check with one issue on the thing counts. With more, like an
 * automation with two of the same finding worded apart, `list_things`
 * hands out the findings of all of them together, and there is no telling
 * which belongs to which line. Then the lines show none, rather than each
 * one the findings of the others. What the check adds stays.
 */
export const checksByIssue = (
  things: readonly HappinessThing[],
): Map<string, HappinessThingCheck[]> => {
  const byIssue = new Map<string, HappinessThingCheck[]>();
  for (const thing of things) {
    for (const check of thing.checks) {
      const [issueId] = check.issue_ids;
      if (check.issue_ids.length !== 1 || issueId === undefined) {
        continue;
      }

      const checks = byIssue.get(issueId);
      if (checks) {
        checks.push(check);
      } else {
        byIssue.set(issueId, [check]);
      }
    }
  }
  return byIssue;
};

/**
 * What putting these issues of a thing right adds to the number: the gains
 * of the checks that filed them, each when this thing is the only one it
 * fails on. Only the issues shown count, so a page that shows one rule
 * does not promise what another rule's findings add.
 */
export const issuesGain = (
  thing: HappinessThing | undefined,
  issues: readonly Pick<RepairsIssue, "issue_id">[],
  happiness: SpookHappiness | null,
): number => {
  if (!thing) {
    return 0;
  }

  const shown = new Set(issues.map((issue) => issue.issue_id));
  return thing.checks
    .filter((check) => check.issue_ids.some((issueId) => shown.has(issueId)))
    .reduce((sum, check) => sum + checkGain(check, happiness), 0);
};

/** What opens a thing in VS Code, from a menu. */
export const vscodeMenuItem = (
  label: string,
  open: () => void,
): DropdownMenuItem => ({
  label,
  icon: "i-mdi-microsoft-visual-studio-code",
  onSelect: open,
});

/**
 * The menu of one finding: ignore it, read more about it when its check has
 * a page for that, and open what it is about when VS Code can.
 */
export const issueMenu = (
  issue: Pick<RepairsIssue, "learn_more_url">,
  labels: { ignore: string; learnMore: string; vscode: string },
  ignore: () => void,
  openInVSCode?: () => void,
): DropdownMenuItem[] => [
  { label: labels.ignore, icon: "i-mdi-eye-off-outline", onSelect: ignore },
  ...(issue.learn_more_url
    ? [
        {
          label: labels.learnMore,
          icon: "i-mdi-book-open-variant",
          to: referralLink(issue.learn_more_url),
          target: "_blank",
        },
      ]
    : []),
  ...(openInVSCode ? [vscodeMenuItem(labels.vscode, openInVSCode)] : []),
];
