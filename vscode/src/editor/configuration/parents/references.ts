import { commands, languages, Location, Range, window } from "vscode";

import { t } from "../../../i18n.ts";
import type { ConfigurationFile } from "../file-providers.ts";
import type { Link } from "../project.ts";
import {
  type configurationProjects,
  type ConfigurationSource,
  projectUri,
} from "../workspace.ts";

function includingFiles(source: ConfigurationSource, targets: string[]) {
  const { data, folder } = source;
  const locations: Location[] = [];
  const seen = new Set<Link>();
  // The set iterator visits newly added parents, once per file even in a
  // cycle. A directory can include several children at the same YAML span.
  const paths = new Set(targets);
  for (const target of paths) {
    for (const { path, link } of data.parents(target)) {
      if (seen.has(link)) continue;
      seen.add(link);
      paths.add(path);
      const start = data.linePos(path, link.start);
      const end = data.linePos(path, link.end);
      if (!start?.line || !end?.line) continue;
      locations.push(
        new Location(
          projectUri(folder, path),
          new Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1),
        ),
      );
    }
  }
  return locations;
}

export function registerIncludeReferences(
  local: Pick<ConfigurationFile, "selector" | "source">,
) {
  return languages.registerReferenceProvider(local.selector, {
    async provideReferences(doc, position, _context, token) {
      if (token.isCancellationRequested) return;
      const source = await local.source(doc);
      if (!source?.current() || token.isCancellationRequested) return;
      const offset = doc.offsetAt(position);
      const link = source.links.find(
        ({ start, end }) => start <= offset && offset <= end,
      );
      if (link?.targets.length) return includingFiles(source, link.targets);
    },
  });
}

export function registerIncludingFiles(
  projects: ReturnType<typeof configurationProjects>,
) {
  return commands.registerCommand("spook.showIncludeReferences", async () => {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const source = await projects.get(editor.document);
    if (window.activeTextEditor !== editor) return;
    if (!source) {
      void window.showInformationMessage(
        t(
          "Open an included YAML file in a trusted Home Assistant configuration folder.",
        ),
      );
      return;
    }
    if (!source.current()) return;
    const locations = includingFiles(source, [source.path]);
    if (source.data.limited)
      window.setStatusBarMessage(
        t("Spook checked only part of this configuration."),
        5000,
      );
    if (!locations.length) {
      void window.showInformationMessage(
        t("No including files found in this configuration."),
      );
      return;
    }
    await commands.executeCommand(
      "editor.action.showReferences",
      editor.document.uri,
      editor.selection.active,
      locations,
    );
  });
}
