import {
  languages,
  Location,
  type Position,
  Range,
  type TextDocument,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Remote } from "../../../connection/session.ts";
import {
  type CompletionSource,
  type ResolveSource,
  yamlSelector,
} from "../../completion/source.ts";
import {
  type configurationProjects,
  projectUri,
} from "../../configuration/workspace.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { directScript } from "../../scripts/identities.ts";
import { definitionSource, registryIdentity } from "./identity.ts";
import { entityReferenceAt } from "./reference.ts";

export type ResolveInput = (
  doc: TextDocument,
  position: Position,
  source: CompletionSource,
  current: () => boolean,
) => Promise<string | undefined>;

export function entityNavigation(
  projects: Pick<ReturnType<typeof configurationProjects>, "forFolder">,
  linked: (folder: WorkspaceFolder) => boolean,
  current: () => Remote | undefined,
  resolve: ResolveSource,
  summary?: (remote: Remote, entity: Entity) => Location | undefined,
  resolveInput?: ResolveInput,
) {
  const folders = () =>
    (workspace.workspaceFolders ?? []).filter(
      (folder) => folder.uri.scheme !== "spook" && linked(folder),
    );
  const provider = languages.registerDefinitionProvider(yamlSelector, {
    async provideDefinition(doc, position, token) {
      const remote = current();
      if (!remote || !workspace.isTrusted || (!summary && !folders().length))
        return;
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
      // Even an input named entity_id can be ordinary text. Only its
      // blueprint selector can establish what the value represents.
      let id = source.blueprintInput
        ? undefined
        : entityReferenceAt(source.text, offset - source.start, source.kind);
      if (!id && resolveInput) {
        id = await resolveInput(doc, position, source, valid).catch(
          () => undefined,
        );
        if (!valid()) return;
      }
      if (!id || id.startsWith("script.")) return;
      // Managed drafts have their own provider that opens the stored document.
      if (id.startsWith("automation.") && doc.uri.scheme === "spook") return;
      const match = await find(remote, source.data, id, valid);
      if (!valid()) return;
      if (match) return match.current() ? match.location : undefined;
      if (!summary) return;
      // VS Code also resolves definitions on hover. Only return a location
      // here so the interactive inspector never opens on a passive lookup.
      const entities = await source.data.entities().catch(() => []);
      const entity = entities.find((entry) => entry.id === id);
      if (entity && valid()) return summary(remote, entity);
    },
  });
  async function snapshot(valid: () => boolean) {
    const roots = folders();
    const loaded = await Promise.all(
      roots.map((folder) => projects.forFolder(folder).catch(() => undefined)),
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
    return { roots, loaded, fresh };
  }

  async function findScript(
    remote: Remote,
    action: string,
    stillCurrent: () => boolean = () => true,
  ) {
    const valid = () =>
      workspace.isTrusted && current() === remote && stillCurrent();
    if (!directScript(action) || !valid()) return;
    const { roots, loaded, fresh } = await snapshot(valid);
    if (!fresh()) return;
    let location: Location | undefined;
    for (const [i, project] of loaded.entries()) {
      if (!project) return;
      for (const { path, start, end } of project.data.scriptDefinitions(
        action,
      )) {
        if (location || project.data.parents(path).length > 1) return;
        location = new Location(
          projectUri(roots[i], path),
          new Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1),
        );
      }
    }
    return location && { location, current: fresh };
  }

  async function find(
    remote: Remote,
    data: HomeData,
    id: string,
    stillCurrent: () => boolean = () => true,
  ) {
    const valid = () =>
      workspace.isTrusted && current() === remote && stillCurrent();
    if (!valid() || !folders().length) return;
    try {
      const target = (await data.targets())?.lookup("entity", id);
      const source =
        id.startsWith("automation.") &&
        target?.integrations?.length === 1 &&
        target.integrations[0] === "automation"
          ? "automation"
          : definitionSource(id, target?.integrations);
      if (
        !target ||
        target.id !== id ||
        !source ||
        source === "managed" ||
        !valid()
      )
        return;
      const platform = target.integrations![0];
      // Storage helpers can have the same registry identity as a YAML key.
      if (source === "helper") {
        const entity = (await data.entities()).find((entry) => entry.id === id);
        if (entity?.editable !== false || !valid()) return;
      }
      const { roots, loaded, fresh } = await snapshot(valid);
      if (
        !fresh() ||
        !loaded.some((project) =>
          project?.data.definitions.some(
            (d) => d.platform === platform && id.startsWith(d.domain + "."),
          ),
        )
      )
        return;
      const entry = await remote.client.request("config/entity_registry/get", {
        entity_id: target.id,
      });
      const identity = registryIdentity(entry, id, platform);
      if (!identity || !fresh()) return;
      let result: Location | undefined;
      for (const [i, project] of loaded.entries()) {
        if (!project) return;
        for (const definition of project.data.definitions) {
          if (
            definition.platform !== platform ||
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
      return result && { location: result, current: fresh };
    } catch {
      // Registry entries and linked folders can disappear while resolving.
      return;
    }
  }
  return { provider, find, findScript };
}
