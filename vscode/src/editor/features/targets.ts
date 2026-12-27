import { registerTryHover } from "../dry-run/alias-hover.ts";
import { registerHelperCreation } from "../helpers/create.ts";
import { registerHelperHints } from "../helpers/hints.ts";
import { registerNoteHover } from "../hover/note-hover.ts";
import type { lineEnds } from "../live/line-ends.ts";
import type { HomeFollower } from "../live-home.ts";
import { registerIgnore } from "../targets/ignore/ignore-editor.ts";
import { fileItems } from "../targets/ignore/items.ts";
import { registerMissingReplacement } from "../targets/missing/editor.ts";
import { registerTargetNames } from "../targets/names/provider.ts";
import { registerTargetProblems } from "../targets/target-problems.ts";
import { registerAliasHover } from "../why/alias-hover.ts";
import type { Shared } from "./shared.ts";

// The entities, devices, areas, floors and labels in the YAML: what they are
// called, and what to do about one that is not there.
export function registerTargets(
  {
    context,
    home: { current, away, data, dataFor, sameVisit },
    files: { lookup },
    projects,
    linked,
    relinked,
    filesChanged,
  }: Shared,
  ends: ReturnType<typeof lineEnds>,
) {
  const ignores = registerIgnore(context, lookup, (doc) =>
    fileItems({ projects, linked: linked.resolve }, doc),
  );
  const helpers = registerHelperCreation(context, {
    current,
    away,
    data,
    sameVisit,
  });
  const targets = registerTargetProblems(
    context,
    lookup,
    dataFor,
    linked.resolve,
    helpers.offer,
  );
  const hints = registerHelperHints(context, lookup, linked.resolve);
  const clearMissing = registerMissingReplacement(context, targets);

  // Before the other hovers: what comes first here goes below them.
  context.subscriptions.push(registerNoteHover(targets.resolve, lookup));
  registerAliasHover(context, targets.resolve, lookup);
  context.subscriptions.push(
    registerTryHover(data, { lookup, resolve: linked.resolve }),
  );
  const names = registerTargetNames(targets.resolve, ends, away);
  context.subscriptions.push(names.disposable);

  filesChanged.event(() => {
    targets.refreshConfiguration();
    hints.refresh();
  });
  relinked.event(names.refresh);

  const follower: HomeFollower = {
    leave() {
      clearMissing();
      helpers.clear();
    },
    changeHome({ remote, away: lost, home, sameHome }) {
      ignores.changeHome(remote, home);
      hints.changeHome(remote, home);
      if (lost) targets.hold();
      else targets.update();
      if (sameHome) names.refresh();
      else names.forget();
    },
    homeChanged: ({ remote }) => helpers.changeHome(remote),
    homeStarted(remote) {
      targets.update();
      names.refresh();
      helpers.changeHome(remote);
    },
    heard(type, event) {
      targets.update(type, event);
      if (type === "repairs_issue_registry_updated") ignores.changed(event);
      if (type.endsWith("_registry_updated")) names.refresh();
    },
  };

  return { follower, targets, names };
}
