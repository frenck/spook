import {
  type DocumentSelector,
  Hover,
  languages,
  Location,
  Position,
} from "vscode";

import { scriptLookup } from "../navigation/script-lookup.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { BlueprintHome } from "./blueprints/editor.ts";
import { includeCard } from "./includes/card.ts";
import type { OpenFileChecks } from "./open-file-checks.ts";
import { projectLocation } from "./project-location.ts";
import { scriptFieldDefinition } from "./script-field.ts";
import { secretHover } from "./secret-editor.ts";
import { type ConfigurationProjects, projectUri } from "./workspace.ts";

// The files an include reads, or the field of a script that an action fills in.
export function fileDefinitions(
  selector: DocumentSelector,
  projects: ConfigurationProjects,
  live?: BlueprintHome,
) {
  return languages.registerDefinitionProvider(selector, {
    async provideDefinition(doc, position, token) {
      const source = await projects.get(doc);
      const link = source?.links.find((ref) =>
        rangeOf(doc, ref).contains(position),
      );
      if (source && link)
        return link.targets.map(
          (path) =>
            new Location(projectUri(source.folder, path), new Position(0, 0)),
        );
      if (!source || token.isCancellationRequested) return;
      const version = doc.version;
      const lookup = scriptLookup(
        async () => (await live?.(doc))?.data,
        () =>
          !token.isCancellationRequested &&
          !doc.isClosed &&
          version === doc.version &&
          source.current(),
      );
      const field = await scriptFieldDefinition(
        source.data,
        source.path,
        doc.getText(),
        doc.offsetAt(position),
        lookup.read,
      );
      if (!field || !(await lookup.valid())) return;
      return projectLocation(source.folder, field);
    },
  });
}

export function fileHovers(
  selector: DocumentSelector,
  projects: ConfigurationProjects,
  checks: OpenFileChecks,
) {
  return languages.registerHoverProvider(selector, {
    async provideHover(doc, position) {
      const source = await projects.get(doc);
      const note = source?.current() && checks.noteAt(doc, position);
      if (note) return note;

      const link = source?.links.find((ref) =>
        rangeOf(doc, ref).contains(position),
      );
      if (source && link)
        return new Hover(includeCard(link, source.data), rangeOf(doc, link));
      const secret = source?.secretRefs.find((ref) =>
        rangeOf(doc, ref).contains(position),
      );
      if (source && secret) return secretHover(doc, source, secret);
    },
  });
}
