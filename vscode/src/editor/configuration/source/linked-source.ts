import { Location, Range, workspace, type WorkspaceFolder } from "vscode";

import type { Remote } from "../../../connection/session.ts";
import type { DocumentRef } from "../../drafts/draft.ts";
import { registryIdentity } from "../../navigation/entities/identity.ts";
import {
  type configurationProjects,
  folderOf,
  projectUri,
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
    let id = key && ref.kind === "script" ? "script." + key : key;
    if (
      (!id && ref.kind !== "dashboard" && ref.kind !== "scene") ||
      !workspace.isTrusted ||
      current() !== remote
    )
      return;
    const roots = folders();
    if (!roots.length) return;
    if (ref.kind === "scene") {
      if (!ref.id.startsWith("scene.")) return;
      const entry = await remote.client
        .request("config/entity_registry/get", {
          entity_id: ref.id,
        })
        .catch(() => undefined);
      const identity = registryIdentity(entry, ref.id, "homeassistant");
      if (!identity || (key !== undefined && key !== identity.uniqueId)) return;
      if (!workspace.isTrusted || current() !== remote) return;
      const active = new Set(folders().map((folder) => folder.uri.toString()));
      if (!roots.every((root) => active.has(root.uri.toString()))) return;
      id = identity.uniqueId;
    }
    const loaded = await Promise.all(
      roots.map((root) => projects.forFolder(root)),
    );
    const dashboards =
      ref.kind === "dashboard"
        ? await Promise.all(
            loaded.map(async (project) =>
              project?.data.dashboardSource(ref.id),
            ),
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
      if (ref.kind === "scene") {
        for (const definition of project.data.definitions) {
          if (
            definition.domain !== "scene" ||
            definition.platform !== "homeassistant" ||
            definition.uniqueId !== id
          )
            continue;
          if (result) return;
          const { path, start, end } = definition;
          const uri = projectUri(roots[i], path);
          if (folderOf(uri)?.uri.toString() !== roots[i].uri.toString()) return;
          const from = project.data.linePos(path, start);
          const to = project.data.linePos(path, end);
          if (!from || !to) return;
          result = new Location(
            uri,
            new Range(from.line - 1, from.col - 1, to.line - 1, to.col - 1),
          );
        }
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
