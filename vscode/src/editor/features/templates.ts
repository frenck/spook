import type { TextDocument } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { registerDashboardPreview } from "../dashboards/live-preview/live-preview.ts";
import type { HomeFollower } from "../live-home.ts";
import { managedCounterpart } from "../runs/debug/counterpart.ts";
import { registerScratchpad } from "../scratchpad/register.ts";
import { templateSources } from "../sources.ts";
import { registerTargetInsertion } from "../target-insertion/target-editor.ts";
import { registerTemplateInspection } from "../templates/inspect.ts";
import { registerInspectionActions } from "../templates/inspection-actions.ts";
import { registerTryMacro } from "../templates/macros/try-editor.ts";
import type { registerExplore } from "./explore.ts";
import type { registerRuns } from "./runs.ts";
import type { Shared } from "./shared.ts";

type Later = {
  runs: () => ReturnType<typeof registerRuns>;
  explore: () => ReturnType<typeof registerExplore>;
};

// Templates, in the YAML and on their own: what they give, and trying them.
export function registerTemplates(
  {
    context,
    home: { current, away, data },
    files: { lookup },
    projects,
    linked,
    sources: { resolveSource },
  }: Shared,
  { runs, explore }: Later,
) {
  const { resolveScratch, resolveTemplate } = templateSources({
    data,
    resolveSource,
    linked,
    samplesOf: (doc) => scratchpad.sourceOf(doc).samples,
  });

  const updateDashboardPreview = registerDashboardPreview(
    context,
    current,
    resolveSource,
    (doc) => lookup(doc.uri)?.original,
  );
  registerTargetInsertion(context, current, resolveSource);
  const clearInspection = registerTemplateInspection(
    context,
    current,
    resolveScratch,
  );

  // The saved item that a template is in, for the runs it had.
  async function itemAround(
    remote: Remote,
    doc: TextDocument,
    offset: number,
    valid: () => boolean,
  ) {
    const draft = lookup(doc.uri);
    if (draft)
      return draft.home === remote.home && !draft.isNew && !draft.accessIssue
        ? draft
        : undefined;

    const source = await projects.get(doc);
    if (!source || source.data.limited || !valid()) return;
    const match = await managedCounterpart(
      remote,
      source.data.symbols,
      source.path,
      offset,
      doc.positionAt(offset).line,
    );
    if (!("message" in match) && source.current()) return match;
  }

  const scratchpad = registerScratchpad(context, {
    current,
    away,
    resolve: resolveSource,
    async pick(remote, doc, offset, domain, valid) {
      const item = await itemAround(remote, doc, offset, valid);
      if (!item || !valid() || item.ref.kind !== domain) return;
      return runs().recordings.choose(
        doc,
        {
          source: doc.uri,
          home: remote.home,
          domain,
          key: item.key,
          id: item.ref.id,
        },
        undefined,
        "Choose a run to review its available inputs",
      );
    },
  });
  const macroTries = registerTryMacro({
    current,
    away,
    resolve: resolveTemplate,
    entities: () => explore().entities.leaves(),
  });
  context.subscriptions.push(
    registerInspectionActions(resolveSource),
    scratchpad.hover(resolveTemplate),
    macroTries,
  );

  const follower: HomeFollower = {
    leave() {
      clearInspection();
      macroTries.clear();
      scratchpad.goodbye();
    },
    changeHome({ home }) {
      scratchpad.changeHome();
      updateDashboardPreview(home);
    },
  };

  return { follower, scratchpad, resolveTemplate };
}
