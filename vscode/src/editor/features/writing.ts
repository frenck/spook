import { registerBlueprintAuthoring } from "../blueprints/authoring.ts";
import { registerBlueprintEditing } from "../blueprints/edit.ts";
import { renderInputTarget } from "../blueprints/input-hover.ts";
import { registerActionCompletion } from "../completion/action-completion.ts";
import { registerRequiredInputs } from "../completion/required-editor.ts";
import { registerDashboardEditing } from "../dashboards/editing/editor.ts";
import { registerViewRename } from "../dashboards/editing/rename-editor.ts";
import { registerDashboardReview } from "../dashboards/editing/review.ts";
import { registerDashboardNavigation } from "../dashboards/navigation.ts";
import { registerDraftLinks } from "../dashboards/route-references.ts";
import { registerDashboardViews } from "../dashboards/view-commands.ts";
import { registerDocumentation } from "../hover/hover-markdown.ts";
import type { lineEnds } from "../live/line-ends.ts";
import { registerMenuNames } from "../menu-names.ts";
import { registerDefinitions } from "../navigation/definitions.ts";
import { registerAudit } from "../targets/audit-editor.ts";
import { registerTemplateSnippets } from "../templates/snippets/provider.ts";
import { registerInlineDiagnostics } from "../validation/inline/diagnostics.ts";
import { registerWritingHelp } from "../writing-help.ts";
import { finishesLines } from "../yaml/line-end/typing.ts";
import { ownChanges } from "../yaml/typing/own-changes.ts";
import type { registerDrafts } from "./drafts.ts";
import type { registerSearching } from "./search.ts";
import type { Shared } from "./shared.ts";
import type { registerTemplates } from "./templates.ts";

type Groups = {
  templates: ReturnType<typeof registerTemplates>;
  drafts: ReturnType<typeof registerDrafts>;
  searching: ReturnType<typeof registerSearching>;
};

// Help while typing: what fits here, and changing what is there. None
// of it keeps anything about a home.
export function registerWriting(
  {
    context,
    api,
    home: { current, data, dataFor },
    files,
    projects,
    linked,
    recognized,
    sources: { resolveSource },
  }: Shared,
  { templates: { resolveTemplate }, drafts, searching }: Groups,
  ends: ReturnType<typeof lineEnds>,
) {
  const { lookup } = files;
  // First, so it knows of every edit before the helpers below look at one.
  const own = ownChanges(context.globalState);
  const lines = finishesLines(resolveTemplate, own);
  registerDashboardNavigation(context, resolveSource);

  context.subscriptions.push(
    own,
    registerInlineDiagnostics(ends),
    registerTemplateSnippets(resolveTemplate),
    registerViewRename(projects, files, current),
    registerDashboardEditing(resolveSource, registerDashboardReview(context)),
    registerDefinitions(context, api, files, current, dataFor),
    registerDraftLinks(files, current, api),
    registerAudit(current, data, searching.search),
    registerBlueprintAuthoring(resolveSource, renderInputTarget),
    registerBlueprintEditing(resolveSource),
    registerActionCompletion(lookup, resolveSource, searching.routes),
    registerRequiredInputs(resolveSource),
    ...registerWritingHelp({
      own,
      lines,
      recognized,
      resolveSource,
      resolveTemplate,
      projects,
      lookup,
      openNew: files.openNew,
    }),
    registerDocumentation(),
    registerMenuNames(),
    ...registerDashboardViews(drafts.command, {
      api,
      current,
      lookup,
      projects,
      linked,
    }),
  );
}
