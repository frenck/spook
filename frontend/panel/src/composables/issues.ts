/**
 * The issues Spook raised, kept up to date while a page shows them.
 *
 * Followed with `followRepairsIssues`, the same as Spook's repairs card on a
 * dashboard: read with Home Assistant's own `repairs/list_issues`, and read
 * again whenever the issue registry changes.
 *
 * With every read, Spook is asked what each issue is about, for the button
 * that keeps that thing out. Kept out, an issue goes once Spook has looked
 * again, a few seconds later. Until then, its row says so and offers to
 * take it back.
 */
import { addSpookExclusion } from "@spook/shared/websocket/exclusions-add";
import {
  fetchSpookExclusions,
  type SpookExclusionList,
} from "@spook/shared/websocket/exclusions-list";
import { removeSpookExclusion } from "@spook/shared/websocket/exclusions-remove";
import {
  fetchSpookIssueOwners,
  type SpookIssueOwner,
} from "@spook/shared/websocket/issues-owners";
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  countBySeverity,
  followRepairsIssues,
  ignoreRepairsIssue,
  isSpookFinding,
  isWelcomeNote,
  sortIssues,
  type RepairsIssue,
} from "@spook/shared/repairs";
import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  type ShallowRef,
} from "vue";
import {
  LIST_KEYS,
  NAMED_KINDS,
  type NamedKind,
  type Names,
} from "../exclusions";
import { useHass } from "../hass";
import { exclusionsChanged, fetchNames } from "./exclusions";
import { useStrings } from "./strings";

export type IssuesProblem = "not_loaded" | "failed";

const sameOwner = (a: SpookIssueOwner, b: SpookIssueOwner) =>
  a.kind === b.kind && a.thing_id === b.thing_id;

// The last change on its way per thing, for every page at once: a toast
// with an undo outlives the page that showed it.
const changing = new Map<string, Promise<unknown>>();

// What was kept out from here and waits for its issues to go, per
// connection to Home Assistant: one list for every page, as an undo from
// a toast can land after its page made way for a new one.
const keptOutLists = new WeakMap<
  object,
  ShallowRef<readonly SpookIssueOwner[]>
>();

const keptOutOn = (connection: object) => {
  let list = keptOutLists.get(connection);
  if (!list) {
    list = shallowRef<readonly SpookIssueOwner[]>([]);
    keptOutLists.set(connection, list);
  }
  return list;
};

/**
 * Runs a change to the list once the changes before it, to the same thing,
 * are done. A keep out and its undo land in the order they were asked,
 * never side by side; changes to other things do not wait for it.
 */
const inTurn = <Result>(
  owner: SpookIssueOwner,
  change: () => Promise<Result>,
): Promise<Result> => {
  const key = `${owner.kind}|${owner.thing_id}`;
  const turn = (changing.get(key) ?? Promise.resolve()).then(change);
  // How it ends is for the one who asked; the next one only waits.
  const done = turn.catch(() => undefined);
  changing.set(key, done);
  void done.then(() => {
    if (changing.get(key) === done) {
      changing.delete(key);
    }
  });
  return turn;
};

/**
 * `owners` for a page that offers to keep things out: it asks Spook what
 * each issue is about, with every read.
 */
export const useSpookIssues = ({ owners: withOwners = false } = {}) => {
  const hass = useHass();
  const t = useStrings();
  const issues = shallowRef<RepairsIssue[]>([]);
  const loaded = ref(false);
  const problem = ref<IssuesProblem>();
  // Spook's note on top of its first findings is up, and not ignored: all
  // of them were there before Spook came.
  const welcome = ref(false);
  // What each issue is about, by issue ID. An issue not in it has nothing
  // to keep out, or Spook could not say: it gets no button either way.
  const owners = shallowRef<Readonly<Record<string, SpookIssueOwner>>>({});
  // Whether Spook was asked once what the issues are about, answered or
  // not: before that, every issue looks like it is about nothing.
  const ownersAsked = ref(!withOwners);
  const names = shallowRef<Names>({});
  const keptOut = keptOutOn(hass.value.connection);

  let stopped = false;
  // Counts up for every ask, so an answer that arrives after a newer ask
  // started is dropped.
  let generation = 0;

  /**
   * Asks what the issues are about, and the names of what they are about,
   * for the kinds whose names do not come with `hass`. What is no longer
   * the owner of any issue is no longer waited for.
   */
  const readOwners = async () => {
    const current = ++generation;
    // What was kept out when this read started: only that can turn out to
    // be off the list again, not a keep out that lands meanwhile.
    const marked = keptOut.value;
    let answer: Record<string, SpookIssueOwner>;
    let listed: SpookExclusionList | undefined;
    try {
      [{ owners: answer }, listed] = await Promise.all([
        fetchSpookIssueOwners(hass.value),
        // Taken off elsewhere, like under What I skip in Settings, or in
        // another tab, it is no longer kept out.
        marked.length
          ? fetchSpookExclusions(hass.value).then(
              ({ excluded }) => excluded,
              () => undefined,
            )
          : undefined,
      ]);
    } catch {
      // Keep what was known: a row kept out from here keeps its Undo.
      if (!stopped) {
        ownersAsked.value = true;
      }
      return;
    }

    const kinds = NAMED_KINDS.filter((kind) =>
      Object.values(answer).some((owner) => owner.kind === kind),
    );
    const fetched = await Promise.all(
      kinds.map(async (kind: NamedKind) => {
        try {
          return [
            kind,
            await fetchNames(
              hass.value,
              kind,
              t("exclusions_page.default_dashboard"),
            ),
          ] as const;
        } catch {
          return [kind, undefined] as const;
        }
      }),
    );
    if (current !== generation || stopped) {
      return;
    }

    owners.value = answer;
    names.value = Object.fromEntries(fetched) as Names;
    ownersAsked.value = true;
    keptOut.value = keptOut.value.filter(
      (owner) =>
        Object.values(answer).some((other) => sameOwner(owner, other)) &&
        !(
          listed &&
          marked.includes(owner) &&
          !listed[LIST_KEYS[owner.kind]].includes(owner.thing_id)
        ),
    );
  };

  const follower = followRepairsIssues(
    () => hass.value,
    (all) => {
      issues.value = sortIssues(all.filter(isSpookFinding));
      welcome.value = all.some(
        (issue) => isWelcomeNote(issue) && !issue.ignored,
      );
      problem.value = undefined;
      loaded.value = true;
      if (withOwners) {
        void readOwners();
      }
    },
    (error) => {
      problem.value = isNotLoaded(error) ? "not_loaded" : "failed";
      loaded.value = true;
    },
  );

  onScopeDispose(() => {
    stopped = true;
    follower.stop();
  });

  const setIgnored = async (
    issue: RepairsIssue,
    ignore: boolean,
  ): Promise<void> => {
    await ignoreRepairsIssue(hass.value, issue, ignore);
    await follower.refresh();
  };

  const ownerOf = (issue: RepairsIssue): SpookIssueOwner | undefined =>
    owners.value[issue.issue_id];

  /** Whether what this issue is about was kept out from here, just now. */
  const isKeptOut = (issue: RepairsIssue): boolean => {
    const owner = ownerOf(issue);
    return (
      owner !== undefined &&
      keptOut.value.some((other) => sameOwner(owner, other))
    );
  };

  /**
   * Puts what the issue is about on Spook's own list: that one thing,
   * nothing wider. Every issue about it goes with the next look.
   */
  const keepOut = async (owner: SpookIssueOwner): Promise<void> => {
    await inTurn(owner, () =>
      addSpookExclusion(hass.value, owner.kind, owner.thing_id),
    );
    exclusionsChanged();
    if (!keptOut.value.some((other) => sameOwner(owner, other))) {
      keptOut.value = [...keptOut.value, owner];
    }
  };

  /** Takes it off the list again. Its issues come back with the next look. */
  const letBackIn = async (owner: SpookIssueOwner): Promise<void> => {
    await inTurn(owner, () =>
      removeSpookExclusion(hass.value, owner.kind, owner.thing_id),
    );
    exclusionsChanged();
    keptOut.value = keptOut.value.filter((other) => !sameOwner(owner, other));
  };

  return {
    loaded,
    ownersAsked,
    problem,
    open: computed(() => issues.value.filter((issue) => !issue.ignored)),
    ignored: computed(() => issues.value.filter((issue) => issue.ignored)),
    counts: computed(() => countBySeverity(issues.value)),
    welcome,
    names,
    setIgnored,
    ownerOf,
    isKeptOut,
    keepOut,
    letBackIn,
  };
};
