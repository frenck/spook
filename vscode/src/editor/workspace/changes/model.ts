import {
  compareText,
  dateTimeText,
  longAgoText,
  momentText,
  t,
} from "../../../i18n.ts";
import { displayName } from "../../../connection/home.ts";
import { homeName } from "../../../connection/home-name.ts";
import type { Answer } from "./answers.ts";
import { blockedOriginal, type RevisionState } from "./revisions.ts";
import { newestFirst, type LocalDraft } from "../../drafts/restore.ts";

function homeLabel(home: string) {
  // Recovery metadata can outlive a connection. Never display what is not an
  // address, and never let it hide drafts from other homes.
  return /^https?:\/\//i.test(home) && URL.canParse(home)
    ? homeName(home)
    : t("Unknown home");
}

// Number visible homes first so missing recovery entries never renumber the tree.
export function draftHomeLabels(
  found: LocalDraft[],
  missing: LocalDraft[] = [],
) {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const entries of [found, missing]) {
    const homes = new Set(entries.map(({ home }) => home));
    for (const home of [...homes].sort((a, b) => compareText(a, b))) {
      if (labels.has(home)) continue;
      const label = homeLabel(home);
      const index = (counts.get(label) ?? 0) + 1;
      counts.set(label, index);
      labels.set(home, index === 1 ? label : label + " (" + index + ")");
    }
  }
  return labels;
}

const newKinds = {
  automation: "New automation",
  script: "New script",
  dashboard: "New dashboard",
  scene: "New scene",
};
const kinds = {
  automation: "Automation",
  script: "Script",
  dashboard: "Dashboard",
  scene: "Scene",
};

const revisions = {
  changed: [
    "Changed in Home Assistant",
    t("Review the changes in Home Assistant before saving this draft."),
  ],
  replaced: [
    "Replaced in Home Assistant",
    t("A different item now uses this ID in Home Assistant."),
  ],
  inaccessible: [
    "No longer editable",
    t(
      "Home Assistant could not find the original or no longer allows editing it here.",
    ),
  ],
  current: [
    "Original unchanged",
    t(
      "Home Assistant still has the version this draft started from. Your edits are local.",
    ),
  ],
  unavailable: [
    "Check unavailable",
    t("Could not check the version in Home Assistant."),
  ],
};

// A clock that was wrong once can leave a time that is still to come.
const clockDifference = 60_000;

// Nothing for a draft without a time. Unknown is not the same as today.
export function editedText({ edited }: LocalDraft, now = Date.now()) {
  if (edited === undefined || edited > now + clockDifference) return;
  return longAgoText(edited, now);
}

// Says from when the answer is. While the home is away, that is all there is
// to say: what it answered before is not how it is now.
function askedText({ state, at }: Answer, away: boolean, now: number) {
  const time = momentText(at, now);
  return away
    ? t(
        "Spook last asked the home at {0}. The answer was: {1}.",
        time,
        t(revisions[state][0]),
      )
    : t("Spook last asked the home at {0}.", time);
}

function child(
  entry: LocalDraft,
  now: number,
  revisionState?: RevisionState,
  asked?: string,
) {
  const { ref, creationPending, dirty } = entry;
  const fresh = entry.key.startsWith("new:");
  const kind = t((fresh ? newKinds : kinds)[ref.kind]);
  function caption(value?: string) {
    if (value === entry.key || value === entry.id) return;
    const name = displayName(value, "");
    if (
      !name ||
      name === entry.key ||
      name === entry.id ||
      /^(?:new:|!secret\b)|:\/\//i.test(name)
    )
      return;
    return name;
  }
  const reference = caption(ref.id);
  const label = caption(entry.name) ?? reference ?? kind;
  const identifier = !fresh && reference !== label ? reference : undefined;
  const status = dirty ? t("Unsaved changes") : t("Kept as a draft");
  const revision = revisionState && revisions[revisionState];
  const age = editedText(entry, now);
  const summary = (age?: string) =>
    [
      creationPending && t("Creation unconfirmed"),
      age,
      revision && t(revision[0]),
      status,
      label !== kind && kind,
    ]
      .filter(Boolean)
      .join(" · ");
  const detail = [
    creationPending && t("Check Home Assistant before creating another copy."),
    revision?.[1],
    blockedOriginal(revisionState) &&
      t("Duplicate this draft to keep your edits in a new item."),
    asked,
    identifier,
    age && t("Last edited: {0}", dateTimeText(entry.edited!)),
    dirty
      ? t("This editor has unsaved changes.")
      : t("VS Code keeps this draft. It is not in Home Assistant yet."),
    !fresh &&
      entry.hasOriginal === false &&
      t("No local original is available for comparison."),
  ]
    .filter(Boolean)
    .join("\n");
  return {
    entry,
    label,
    identifier,
    description: summary(age),
    // Read aloud, how long ago needs to say what was so long ago.
    spoken: summary(age && t("Last edited: {0}", age)),
    asked,
    detail,
    ...(revisionState && { revisionState }),
  };
}

export function draftGroups(
  found: LocalDraft[],
  activeHome?: string,
  answers?: ReadonlyMap<string, Answer>,
  // The connection dropped. The home keeps its place, but not its claims.
  away = false,
  now = Date.now(),
) {
  const groups = new Map<string, ReturnType<typeof child>[]>();
  for (const entry of found) {
    const children = groups.get(entry.home) ?? [];
    const active = entry.home === activeHome && !entry.key.startsWith("new:");
    const answer = active ? answers?.get(entry.id) : undefined;
    const state =
      active && !away
        ? (answer?.state ??
          entry.accessIssue ??
          (entry.conflict ? "changed" : undefined))
        : undefined;
    const asked = answer && askedText(answer, away, now);
    children.push(child(entry, now, state, asked));
    groups.set(entry.home, children);
  }
  const labels = draftHomeLabels(found);
  return [...groups]
    .map(([home, children]) => {
      const label = labels.get(home)!;
      children.sort(
        (a, b) =>
          newestFirst(a.entry, b.entry) ||
          compareText(a.label, b.label) ||
          compareText(a.entry.id, b.entry.id),
      );
      return { home, label, children };
    })
    .sort(
      (a, b) =>
        Number(b.home === activeHome) - Number(a.home === activeHome) ||
        compareText(a.label, b.label),
    );
}
