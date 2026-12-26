import { folderOf } from "../configuration/workspace.ts";
import { registerCopilotActions } from "../copilot/actions.ts";
import { registerProposalReview } from "../copilot/proposal.ts";
import { registerEditorTools } from "../copilot/tools.ts";
import type { registerDryRuns } from "./dry-runs.ts";
import type { Shared } from "./shared.ts";

// What an assistant can look at and suggest.
export function registerCopilot(
  { context, home, files: { lookup }, projects, linked }: Shared,
  { differences, tryCompared }: ReturnType<typeof registerDryRuns>,
  trace: Parameters<typeof registerEditorTools>[1]["trace"],
) {
  const stageProposal = registerProposalReview(context, {
    sameVisit: home.sameVisit,
    summary: differences,
    homeOf(doc) {
      if (lookup(doc.uri)) return home.dataFor(doc);
      const folder = folderOf(doc.uri);
      return folder && linked.linked(folder) ? home.data() : undefined;
    },
    tryNow: tryCompared,
    lookup,
    source: projects.get,
  });
  const editorTools = registerEditorTools(context, {
    stageProposal,
    trace,
    current: home.current,
    lookup,
    source: projects.get,
    linked: linked.linked,
  });
  registerCopilotActions(context, {
    lookup,
    configuration: linked.activeConfiguration,
    dashboard: linked.activeDashboard,
    topics: linked.activeTopics,
    tools: editorTools,
  });

  return { editorTools };
}
