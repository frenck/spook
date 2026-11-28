/**
 * The issues Spook raised, kept up to date while a page shows them.
 *
 * Read with Home Assistant's own `repairs/list_issues`, and read again
 * whenever the issue registry changes: Spook finds something new, somebody
 * fixes one in Settings, or ignores one here.
 */
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  fetchRepairsIssues,
  ignoreRepairsIssue,
  isSpookFinding,
  ISSUE_REGISTRY_UPDATED,
  SEVERITIES,
  type RepairsIssue,
  type Severity,
} from "@spook/shared/repairs";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";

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

export type IssuesProblem = "not_loaded" | "failed";

export const useSpookIssues = () => {
  const hass = useHass();
  const issues = shallowRef<RepairsIssue[]>([]);
  const loaded = ref(false);
  const problem = ref<IssuesProblem>();

  // A change while a read is under way gets one more read after it, not a
  // pile of them: pressing ignore on a few in a row is a few events.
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
          issues.value = sortIssues(
            (await fetchRepairsIssues(hass.value)).filter(isSpookFinding),
          );
          problem.value = undefined;
        } catch (error) {
          problem.value = isNotLoaded(error) ? "not_loaded" : "failed";
        }
      } while (readAgain);
      loaded.value = true;
    })();

    try {
      await reading;
    } finally {
      reading = undefined;
    }
  };

  let stopped = false;
  let unsubscribe: (() => Promise<void>) | undefined;
  hass.value.connection
    .subscribeEvents(() => void read(), ISSUE_REGISTRY_UPDATED)
    .then((stop) => {
      if (stopped) {
        void stop();
        return;
      }
      unsubscribe = stop;
    })
    .catch(() => {
      // Without the subscription the list is read once, and again after
      // every ignore or undo here. Still right, only not live.
    });

  onScopeDispose(() => {
    stopped = true;
    void unsubscribe?.();
  });

  void read();

  const setIgnored = async (
    issue: RepairsIssue,
    ignore: boolean,
  ): Promise<void> => {
    await ignoreRepairsIssue(hass.value, issue, ignore);
    await read();
  };

  return {
    loaded,
    problem,
    open: computed(() => issues.value.filter((issue) => !issue.ignored)),
    ignored: computed(() => issues.value.filter((issue) => issue.ignored)),
    counts: computed(() => countBySeverity(issues.value)),
    setIgnored,
  };
};
