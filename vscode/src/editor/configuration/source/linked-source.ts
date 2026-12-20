import { Location, Range, workspace, type WorkspaceFolder } from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { DocumentRef } from "../../drafts/draft.ts";
import {
  folderOf,
  projectUri,
  type configurationProjects,
} from "../workspace.ts";

export function linkedSource(
  projects: Pick<ReturnType<typeof configurationProjects>, "forFolder">,
  linked: (folder: WorkspaceFolder) => boolean,
  current: () => Remote | undefined,
) {
  function folders() {
    return (workspace.workspaceFolders ?? []).filter(
      (folder) => folder.uri.scheme !== "spook" && linked(folder),
    );
  }

  return async (
    remote: Remote,
    ref: DocumentRef,
    key?: string,
  ): Promise<Location | undefined> => {
    // Entity IDs can change independently of the YAML key.
    const id = key && ref.kind === "script" ? "script." + key : key;
    if (
      (!id && ref.kind !== "dashboard") ||
      !workspace.isTrusted ||
      current() !== remote
    )
      return;
    const roots = folders();
    const loaded = await Promise.all(
      roots.map((root) => projects.forFolder(root)),
    );
    const dashboards =
      ref.kind === "dashboard"
        ? await Promise.all(
            loaded.map((project) => project?.data.dashboardSource(ref.id)),
          )
        : [];
    if (!workspace.isTrusted || current() !== remote) return;
    const active = new Set(folders().map((folder) => folder.uri.toString()));
    if (active.size !== roots.length) return;

    let result: Location | undefined;
    for (const [i, project] of loaded.entries()) {
      if (
        !project?.current() ||
        project.data.limited ||
        !active.has(roots[i].uri.toString())
      )
        return;
      if (ref.kind === "dashboard") {
        const source = dashboards[i];
        if (source?.problem === "not-declared") continue;
        if (!source?.path || result) return;
        const uri = projectUri(roots[i], source.path);
        if (folderOf(uri)?.uri.toString() !== roots[i].uri.toString()) return;
        result = new Location(uri, new Range(0, 0, 0, 0));
        continue;
      }
      for (const symbol of project.data.symbols) {
        if (symbol.kind !== ref.kind || symbol.id !== id) continue;
        if (result) return;
        const { path, line, column } = symbol;
        const uri = projectUri(roots[i], path);
        if (folderOf(uri)?.uri.toString() !== roots[i].uri.toString()) return;
        result = new Location(uri, new Range(line, column, line, column));
      }
    }
    return result;
  };
}
