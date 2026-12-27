import { type Uri, workspace, type WorkspaceFolder } from "vscode";

import { flowContext } from "../../configuration/package-scope.ts";
import { readSources } from "../../configuration/source-reads.ts";
import {
  type configurationProjects,
  folderOf,
  projectUri,
} from "../../configuration/workspace.ts";
import type { TargetDocument } from "../target-repairs.ts";

type LinkedFile = {
  uri: Uri;
  label: string;
  description: string;
  text: string;
  kind: TargetDocument;
  current: () => boolean;
};

// Files with automations and scripts, or with a part of the configuration that
// can have them.
const areas = new Set([
  "root",
  "package",
  "packages",
  "homeassistant",
  "template",
  "dashboard",
]);

export async function linkedFiles(
  projects: ReturnType<typeof configurationProjects>,
  linked: (folder: WorkspaceFolder) => boolean,
  current: () => boolean,
  cancelled: () => boolean,
) {
  const files: LinkedFile[] = [];
  let skipped = 0;
  let characters = 0;
  let remaining = 512;
  const active = () => workspace.isTrusted && current() && !cancelled();
  for (const folder of workspace.workspaceFolders ?? []) {
    if (!active()) break;
    if (folder.uri.scheme === "spook" || !linked(folder)) continue;
    const project = await projects.forFolder(folder);
    if (!project || project.data.limited) {
      skipped++;
      continue;
    }
    const { data } = project;
    for (const links of data.links.values())
      for (const link of links)
        if (
          link.problem &&
          (link.domain === "automation" || link.domain === "script")
        )
          skipped++;
    const valid = () => project.current() && current() && linked(folder);
    const paths = new Set([...data.links.keys(), ...data.dashboards]);
    const candidates: Omit<LinkedFile, "text">[] = [];
    for (const path of paths) {
      if (!active() || !valid()) break;
      if (!remaining) {
        skipped++;
        continue;
      }
      const included = data.links.has(path);
      const area = included ? data.area(path) : "dashboard";
      const domain = included ? data.domain(path) : undefined;
      if (
        !areas.has(area ?? "") &&
        domain !== "automation" &&
        domain !== "script"
      )
        continue;
      const uri = projectUri(folder, path);
      // A nested workspace folder can belong to another home.
      const owns = () =>
        valid() && folderOf(uri)?.uri.toString() === folder.uri.toString();
      remaining--;
      candidates.push({
        uri,
        label: path,
        description: folder.name,
        kind:
          area === "dashboard"
            ? "dashboard"
            : { domain: flowContext({ data, path }), area },
        current: owns,
      });
    }
    const read = data.sourceReader(candidates.map(({ label }) => label));
    const sources = readSources(
      candidates,
      async (file) => (file.current() ? read(file.label) : undefined),
      () => active() && valid(),
    );
    for await (const { item, text } of sources) {
      if (
        text === undefined ||
        !item.current() ||
        characters + text.length > 4_000_000
      ) {
        skipped++;
        continue;
      }
      characters += text.length;
      files.push({ ...item, text });
    }
  }
  return {
    files: active() ? files.filter((file) => file.current()) : [],
    skipped,
  };
}
