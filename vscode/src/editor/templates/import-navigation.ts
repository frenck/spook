import { FileType, languages, Location, Uri, workspace } from "vscode";

import { configuration } from "../configuration/paths.ts";
import type {
  configurationProjects,
  ConfigurationSource,
} from "../configuration/workspace.ts";
import { importedTemplate, macroOffset } from "./imports.ts";

export function registerTemplateImports(
  projects: ReturnType<typeof configurationProjects>,
) {
  return languages.registerDefinitionProvider(
    [
      { scheme: "spook-config", pattern: "**/*.{yaml,yml}" },
      { scheme: "spook-config", pattern: "**/custom_templates/**/*.jinja" },
      { scheme: "file", pattern: "**/*.{yaml,yml}" },
      { scheme: "file", pattern: "**/custom_templates/**/*.jinja" },
    ],
    {
      async provideDefinition(doc, position, token) {
        const folder = workspace.getWorkspaceFolder(doc.uri);
        const version = doc.version;
        let source: ConfigurationSource | undefined;
        const current = (uri: Uri) =>
          workspace.isTrusted &&
          (!source || source.current()) &&
          !token.isCancellationRequested &&
          !doc.isClosed &&
          version === doc.version &&
          workspace.getWorkspaceFolder(uri)?.uri.toString() ===
            folder?.uri.toString();
        if (!folder || !current(doc.uri)) return;
        const yaml = !doc.uri.path.endsWith(".jinja");
        const text = doc.getText();
        if (
          text.length > 1_000_000 ||
          !text.includes("import") ||
          !text.includes("{%")
        )
          return;
        try {
          if (yaml) {
            source = await projects.get(doc);
            if (!source || !current(doc.uri)) return;
          } else {
            const root = Uri.joinPath(folder.uri, "custom_templates");
            if (
              !doc.uri.path.startsWith(root.path + "/") ||
              (doc.uri.scheme !== "spook-config" &&
                (
                  await workspace.fs.stat(
                    Uri.joinPath(folder.uri, configuration),
                  )
                ).type !== FileType.File)
            )
              return;
          }
          const target = importedTemplate(text, doc.offsetAt(position), yaml);
          if (!target) return;
          // Check every segment. A symlink can point outside this workspace.
          let uri = folder.uri;
          const parts = ["custom_templates", ...target.path.split("/")];
          for (const [index, part] of parts.entries()) {
            uri = Uri.joinPath(uri, part);
            if (!current(uri)) return;
            const stat = await workspace.fs.stat(uri);
            if (index === parts.length - 1) {
              if (stat.type !== FileType.File || stat.size > 1_000_000) return;
            } else if (stat.type !== FileType.Directory) return;
          }
          if (!current(uri)) return;
          const file = await workspace.openTextDocument(uri);
          if (!current(uri) || file.isClosed) return;
          const content = file.getText();
          if (content.length > 1_000_000) return;
          const start = target.macro ? macroOffset(content, target.macro) : 0;
          if (start !== undefined)
            return new Location(uri, file.positionAt(start));
        } catch {
          // Missing or unreadable templates have no definition.
        }
      },
    },
  );
}
