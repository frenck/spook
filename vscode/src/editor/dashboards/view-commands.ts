import type { TextDocument, Uri } from "vscode";

import type { Remote } from "../../connection/session.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import type { configurationProjects } from "../configuration/workspace.ts";
import type { Draft, EditorAPI } from "../drafts/draft.ts";
import type { documentCommands } from "../workspace/document-commands.ts";
import { showDashboard } from "./dashboard-browser.ts";
import { showYamlDashboard } from "./yaml-browser.ts";

type Options = {
  api: EditorAPI;
  current: () => Remote | undefined;
  lookup: (uri: Uri) => Draft | undefined;
  projects: ReturnType<typeof configurationProjects>;
  linked: ReturnType<typeof registerLinkedEditor>;
};

const destinations = {
  viewDashboard: "beside",
  openDashboardExternal: "external",
  copyDashboardLink: "copy",
} as const;

// The ways to look at a dashboard, for a draft and for one in a YAML file.
export function registerDashboardViews(
  command: ReturnType<typeof documentCommands>["command"],
  { api, current, lookup, projects, linked }: Options,
) {
  return Object.entries(destinations).map(([name, destination]) =>
    command(
      name,
      (doc: TextDocument, draft: Draft) => {
        const remote = current();
        return showDashboard(
          doc,
          draft,
          remote?.home === draft.home ? api : undefined,
          destination,
          () => current() === remote && lookup(doc.uri) === draft,
        );
      },
      () => showYamlDashboard(destination, projects, linked, current),
    ),
  );
}
