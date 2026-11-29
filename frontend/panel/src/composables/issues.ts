/**
 * The issues Spook raised, kept up to date while a page shows them.
 *
 * Followed with `followRepairsIssues`, the same as Spook's repairs card on a
 * dashboard: read with Home Assistant's own `repairs/list_issues`, and read
 * again whenever the issue registry changes.
 */
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  countBySeverity,
  followRepairsIssues,
  ignoreRepairsIssue,
  isSpookFinding,
  sortIssues,
  type RepairsIssue,
} from "@spook/shared/repairs";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";

export type IssuesProblem = "not_loaded" | "failed";

export const useSpookIssues = () => {
  const hass = useHass();
  const issues = shallowRef<RepairsIssue[]>([]);
  const loaded = ref(false);
  const problem = ref<IssuesProblem>();

  const follower = followRepairsIssues(
    () => hass.value,
    (all) => {
      issues.value = sortIssues(all.filter(isSpookFinding));
      problem.value = undefined;
      loaded.value = true;
    },
    (error) => {
      problem.value = isNotLoaded(error) ? "not_loaded" : "failed";
      loaded.value = true;
    },
  );

  onScopeDispose(follower.stop);

  const setIgnored = async (
    issue: RepairsIssue,
    ignore: boolean,
  ): Promise<void> => {
    await ignoreRepairsIssue(hass.value, issue, ignore);
    await follower.refresh();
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
