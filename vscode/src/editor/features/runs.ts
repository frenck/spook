import type { Remote } from "../../connection/session.ts";
import type { HomeFollower } from "../live-home.ts";
import { registerOutline } from "../outline/outline.ts";
import { practiceHome, practiceRemote } from "../practice/hallway.ts";
import { practiceUri, registerPractice } from "../practice/practice.ts";
import { managedCounterpart } from "../runs/debug/counterpart.ts";
import { registerDebugger } from "../runs/debug/editor.ts";
import { registerEntityInvestigation } from "../runs/entity-investigation.ts";
import { keepMoreRuns } from "../runs/keep-more-runs.ts";
import { registerHistory } from "../runs/run-history.ts";
import type { RunItem } from "../runs/run-list.ts";
import { registerRunTimeline } from "../runs/timeline.ts";
import { showLine } from "../why/line.ts";
import { registerWhy } from "../why/register.ts";
import type { registerExplore } from "./explore.ts";
import type { Shared } from "./shared.ts";

// What an automation or a script did: its recorded runs, why something
// happened, and a run to step through.
export function registerRuns(
  {
    context,
    api,
    home: { current, away, data },
    files: { lookup, sourceUri },
    projects,
    linked,
    filesChanged,
    opening: { openReference, openSelection, openWritten, reopenDraft },
    sources: { resolveSource },
  }: Shared,
  explore: () => ReturnType<typeof registerExplore>,
) {
  const nameOf = (id: string) => explore().entities.nameOf(id);

  // What Home Assistant loads from a file is changed in that file.
  function editItem(remote: Remote, { domain, id }: RunItem, inFile: boolean) {
    const ref = { kind: domain, id };
    return inFile
      ? openSelection({ home: remote.home, ref, file: {} })
      : openReference(remote, ref);
  }

  function keepMore(
    remote: Remote,
    { domain, id }: RunItem,
    key: string,
    keeps: number,
  ) {
    return keepMoreRuns(
      { domain, id, keeps },
      () => openReference(remote, { kind: domain, id }, { key, reveal: false }),
      (doc) => lookup(doc.uri),
    );
  }

  const recordings = registerHistory(
    context,
    // A practice run has its own home, next to any connection.
    (home) => (home === practiceHome ? practiceRemote : current()),
    (recording) =>
      recording.home === practiceHome
        ? practice.open()
        : reopenDraft(recording),
    async (home, ref, key) =>
      home === practiceHome ? practiceUri() : sourceUri(home, ref, key),
    lookup,
    {
      matches: (doc, recording) => {
        if (recording.home === practiceHome)
          return doc.uri.toString() === recording.source.toString();
        const draft = lookup(doc.uri);
        return (
          !!draft &&
          !draft.isNew &&
          !draft.accessIssue &&
          draft.home === recording.home &&
          draft.kind === recording.domain &&
          draft.key === recording.key &&
          draft.ref.id === recording.id
        );
      },
      nameOf,
      saved: async (home, ref) =>
        home === practiceHome ? undefined : api.open(home, ref),
      edit: editItem,
      keepMore,
    },
  );
  const practice = registerPractice(
    context,
    current,
    recordings.open,
    (uri) => recordings.snapshot(uri)?.home === practiceHome,
  );
  const refreshTimeline = registerRunTimeline(
    context,
    current,
    lookup,
    recordings.open,
  );
  const refreshOutline = registerOutline(context, resolveSource, current, {
    lookup,
    open: recordings.open,
  });
  filesChanged.event(() => refreshOutline(away()));

  const refreshDebugger = registerDebugger(
    context,
    current,
    lookup,
    async (remote, doc, cursor) => {
      const source = await projects.get(doc);
      if (!source || source.data.limited) return;
      const valid = () =>
        source.current() &&
        current() === remote &&
        linked.linked(source.folder);
      if (!valid()) return;
      const match = await managedCounterpart(
        remote,
        source.data.symbols,
        source.path,
        doc.offsetAt(cursor),
        cursor.line,
      );
      if (!valid()) return;
      if ("message" in match) return match;
      return {
        ref: match.ref,
        open: (selected: () => boolean) =>
          openReference(remote, match.ref, {
            key: match.key,
            valid: () => selected() && valid(),
          }),
      };
    },
  );
  const investigate = registerEntityInvestigation(
    context,
    current,
    () => data()?.entities(),
    (uri) => lookup(uri)?.home,
    recordings.open,
    (node) => explore().selectedEntity(node),
    nameOf,
  );
  const why = registerWhy(current, {
    data,
    line: (remote, place, valid) =>
      showLine(remote, place, valid, openWritten, (doc) => lookup(doc.uri)),
    open: recordings.open,
  });
  context.subscriptions.push(why);

  const follower: HomeFollower = {
    changeHome({ remote, away: lost, home }) {
      refreshDebugger();
      refreshTimeline();
      refreshOutline(lost);
      why.changeHome(remote, home);
    },
    homeChanged: () => practice.homeChanged(),
    saved: () => refreshTimeline(),
  };

  return { follower, recordings, investigate, why, editItem, keepMore };
}
