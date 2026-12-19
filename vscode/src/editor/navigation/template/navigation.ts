import {
  languages,
  Location,
  Range,
  workspace,
  type WorkspaceFolder,
} from "vscode";
import type { Remote } from "../../../connection/session.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import {
  projectUri,
  type configurationProjects,
} from "../../configuration/workspace.ts";
import { templateIdentity } from "./identity.ts";
import { templateReference } from "./reference.ts";

export function registerTemplateNavigation(
  projects: Pick<ReturnType<typeof configurationProjects>, "forFolder">,
  linked: (folder: WorkspaceFolder) => boolean,
  current: () => Remote | undefined,
  resolve: ResolveSource,
) {
  const folders = () =>
    (workspace.workspaceFolders ?? []).filter(
      (folder) => folder.uri.scheme !== "spook" && linked(folder),
    );
  return languages.registerDefinitionProvider(yamlSelector, {
    async provideDefinition(doc, position, token) {
      const remote = current();
      if (!remote || !workspace.isTrusted || !folders().length) return;
      const offset = doc.offsetAt(position);
      const version = doc.version;
      const source = await resolve(doc, offset);
      if (!source?.data) return;
      const valid = () =>
        !token.isCancellationRequested &&
        workspace.isTrusted &&
        current() === remote &&
        !doc.isClosed &&
        version === doc.version &&
        source.current();
      if (!valid()) return;
      const id = templateReference(
        source.text,
        offset - source.start,
        source.kind,
      );
      if (!id) return;
      try {
        // Only look up IDs advertised by this home. Never send local YAML.
        const target = (await source.data.targets())?.lookup("entity", id);
        if (!target?.integrations?.includes("template") || !valid()) return;
        const roots = folders();
        const loaded = await Promise.all(
          roots.map((folder) => projects.forFolder(folder)),
        );
        function fresh() {
          const active = folders();
          return (
            valid() &&
            active.length === roots.length &&
            roots.every(
              (root, i) =>
                active[i].uri.toString() === root.uri.toString() &&
                loaded[i]?.current() &&
                !loaded[i]?.data.limited,
            )
          );
        }
        if (
          !fresh() ||
          !loaded.some((project) =>
            project?.data.templates.some((d) => id.startsWith(d.domain + ".")),
          )
        )
          return;
        const entry = await remote.client.request(
          "config/entity_registry/get",
          { entity_id: target.id },
        );
        const identity = templateIdentity(entry, id);
        if (!identity || !fresh()) return;
        let result: Location | undefined;
        for (const [i, project] of loaded.entries()) {
          if (!project) return;
          for (const definition of project.data.templates) {
            if (
              definition.domain !== identity.domain ||
              definition.uniqueId !== identity.uniqueId
            )
              continue;
            if (result) return;
            const { path, start, end } = definition;
            const from = project.data.linePos(path, start);
            const to = project.data.linePos(path, end);
            if (!from || !to) return;
            result = new Location(
              projectUri(roots[i], path),
              new Range(from.line - 1, from.col - 1, to.line - 1, to.col - 1),
            );
          }
        }
        return result;
      } catch {
        // Registry entries and linked folders can disappear while resolving.
        return;
      }
    },
  });
}
